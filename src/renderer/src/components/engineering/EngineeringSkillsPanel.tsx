import { useEffect, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { Sparkles } from 'lucide-react'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import { engineeringProfessionalText } from './engineering-professional-text'

type Capability = { id: string; label: string; available: boolean; reason?: string }

const capabilityLabelKeys: Readonly<Record<string, string>> = {
  'survey-adjustment': 'engineeringCapabilitySurveyAdjustment',
  'third-party-monitoring': 'engineeringCapabilityThirdPartyMonitoring',
  'engineering-delivery': 'engineeringCapabilitySurveyDelivery',
  'tender-master': 'engineeringCapabilityTenderPreparation',
  standards: 'engineeringCapabilityStandards'
}
const unavailableReasonKeys: Readonly<Record<string, string>> = {
  'survey runtime unavailable': 'engineeringCapabilitySurveyUnavailable',
  'engineering runtime unavailable': 'engineeringCapabilityMonitoringUnavailable',
  'skill runtime unavailable': 'engineeringCapabilityTemporarilyUnavailable'
}
const implementationDetails = /\b(?:skill|tool|plugin|parser|runtime|api|json|mcp|http|exception|traceback|stack|database|cache|node_modules|ENOMEM|EACCES|ENOENT|SQLITE_[A-Z_]+)\b|(?:\/(?:Users|private|tmp|var)\/|[A-Z]:\\)|[{}[\]]|\b(?:survey|engineering|skill|tool|runtime|capability)_[a-z0-9_-]+\b|\b[a-z][a-z0-9_]*(?:_error|_failed|_unavailable|_denied|_invalid)\b|\b[A-Z][a-z]+(?:Error|Exception)\b|contextHash|sourceSha256|inputHash|projectRevision|networkRevision|开发|代码|接口|工具(?:名称|ID)|参数\s*JSON/i
const professionalRestriction = /水准|高程|坐标|基准|控制点|控制网|观测|平差|基线|闭合|精度|限差|单位|距离|角度|仪器|资料|格式|监测|变形|沉降|成果|规范|\b(?:leveling|elevation|coordinate|datum|control point|control network|observation|adjustment|baseline|GNSS|RINEX|closure|precision|tolerance|units?|distance|angle|instrument|survey data|source data|monitoring data|deformation|settlement|format|standards?|CSV|XLSX|COSA)\b/i

export type EngineeringScenarioCard = {
  id: string
  titleZh: string
  titleEn: string
  descZh: string
  descEn: string
  promptZh: string
  promptEn: string
}

export const ENGINEERING_SCENARIO_CARDS: ReadonlyArray<EngineeringScenarioCard> = [
  {
    id: 'dibao-report',
    titleZh: '编制地保监测日报 / 周报',
    titleEn: 'Metro Protection Daily / Weekly Report',
    descZh: '读取当前项目监测台账与极值统计，按地保成果规范起草日报或周报 Word 初稿',
    descEn: 'Read project monitoring data and extremes to draft a metro protection report',
    promptZh: '请结合当前工程项目的监测数据、变化极值与预警限差情况，按照轨道交通控制保护区第三方监测规范要求，编制本期变形监测日报/周报初稿（含测点统计摘要、工况分析与巡视建议，标注待专业工程师签认）。',
    promptEn: 'Based on the current project monitoring dataset, extremes, and threshold status, draft a metro protection deformation monitoring report with statistical summary and engineering recommendations (marked as AI review draft).'
  },
  {
    id: 'crossing-express',
    titleZh: '穿越工况高频自动化快报',
    titleEn: 'Shield Crossing Express Report',
    descZh: '针对盾构/顶管/基坑穿越既有区间，生成 15min / 2h / 4h 全站仪或静力水准联合快报',
    descEn: 'Generate 15m/2h/4h express monitoring report for shield/excavation crossing',
    promptZh: '请针对既有轨道交通区间穿越施工工况，读取当前工程测点数据，按穿越期高频自动化监测（全站仪/静力水准沉降）联合快报模板起草本期快报及风险提示。',
    promptEn: 'For the active tunnel crossing condition, inspect the current monitoring records and draft a high-frequency automated monitoring express report with risk alerts.'
  },
  {
    id: 'monitoring-plan',
    titleZh: '监测实施方案与测点埋设验收',
    titleEn: 'Monitoring Plan & Point Acceptance',
    descZh: '依据工程类型、控制标准与现场边界编制监测实施方案、基准网及测点验收资料',
    descEn: 'Draft monitoring implementation scheme, datum network, and point acceptance docs',
    promptZh: '请结合当前工程任务背景与现行国家/行业测量与变形监测规范，编制本项目的监测实施方案大纲及测点埋设验收记录表模板（含监测项目、频率、控制标准及预警响应机制）。',
    promptEn: 'Based on the project context and applicable surveying/monitoring standards, prepare a monitoring implementation plan outline and point installation acceptance checklist.'
  },
  {
    id: 'alarm-clearance',
    titleZh: '超限预警分析与消警专报',
    titleEn: 'Threshold Alarm & Clearance Brief',
    descZh: '核查累计变化与变化速率超限测点，梳理原因分析、加密观测建议与消警条件',
    descEn: 'Analyze warning/alarm points, rate trends, re-observation frequency, and clearance',
    promptZh: '请核查当前工程中达到预警值或报警值的监测点位（含本次变化量、累计变化量与变化速率），梳理变形原因研判框架、加密观测建议，并起草预警专报或消警条件核查说明。',
    promptEn: 'Inspect all points approaching or exceeding warning/alarm thresholds, analyze period and cumulative change rates, and draft an alarm briefing or clearance condition review.'
  },
  {
    id: 'survey-adjustment',
    titleZh: '控制网平差复核与精度评定',
    titleEn: 'Control Network Adjustment Review',
    descZh: '核查水准网/导线/CPIII基准声明、闭合差、单位权中误差及最弱点精度并准备成果报告',
    descEn: 'Review datum, closure, unit weight std error, weakest-point precision, and report',
    promptZh: '请读取当前项目的控制网观测资料与平差结果，逐项复核坐标/高程基准声明、路线闭合差、单位权中误差及最弱点点位中误差是否满足规范要求，并给出下一步校核或成果编制建议。',
    promptEn: 'Read the current control network observations and adjustment results, review datum declarations, closures, unit weight standard deviation, and weakest-point precision, and advise next steps.'
  },
  {
    id: 'cpiii-station-check',
    titleZh: 'CPIII 外业多测回限差复核',
    titleEn: 'CPIII Multi-Round Station Check',
    descZh: '逐站核查半测回归零差、2C 互差、竖盘指标差互差及各测回方向与距离较差',
    descEn: 'Review half-round zero closure, 2C spread, index error, and inter-round spreads',
    promptZh: '请结合当前工程导入的全站仪多测回测站检核数据，按 TB 10601 / GB 50308 规范逐项复核各测站的半测回归零差、同测回 2C 互差、指标差互差及各测回方向/平距较差，指出最弱测站并给出处理建议。',
    promptEn: 'Inspect the multi-round total-station check metrics against TB 10601 / GB 50308 tolerances, highlight any marginal stations, and provide engineering recommendations.'
  },
  {
    id: 'control-network-report',
    titleZh: '编制控制网平差技术报告',
    titleEn: 'Draft Control Network Technical Report',
    descZh: '基于外业测站检核、起算基准、最小二乘平差与点位误差椭圆起草技术总结初稿',
    descEn: 'Draft a control network technical report from station checks and adjustment results',
    promptZh: '请结合当前控制网工程的外业测站检核统计、起算控制点配置、验后单位权中误差、自由度及各待定点平差坐标精度，编制一份结构规范的《轨道控制网测量与严密平差技术报告》初稿（标注 AI 辅助草稿，待测量工程师复核签认）。',
    promptEn: 'Based on the station checks, datum constraints, posterior sigma0, degrees of freedom, and adjusted point precisions, draft a structured Control Network Adjustment Technical Report (labeled as AI review draft).'
  },
  {
    id: 'expert-ppt',
    titleZh: '专家评审回复与汇报 PPT',
    titleEn: 'Expert Review Reply & Briefing PPT',
    descZh: '整理评审意见逐条回复矩阵，或调用演示文稿能力生成工程汇报幻灯片',
    descEn: 'Prepare item-by-item expert review replies or generate an engineering briefing deck',
    promptZh: '请结合当前工程项目的资料、阶段成果与核心指标，帮我整理一份结构清晰的工程阶段汇报提纲（如需制作汇报幻灯片，请直接生成可预览编辑的演示文稿）。',
    promptEn: 'Using the current engineering project records and key metrics, prepare a structured project review briefing outline or presentation deck.'
  }
]

const CONTROL_NETWORK_CARD_IDS = new Set([
  'cpiii-station-check',
  'survey-adjustment',
  'control-network-report',
  'expert-ppt'
])

const MONITORING_CARD_IDS = new Set([
  'dibao-report',
  'crossing-express',
  'monitoring-plan',
  'alarm-clearance',
  'expert-ppt'
])

export function scenarioCardsForTaskType(taskType?: string): ReadonlyArray<EngineeringScenarioCard> {
  if (
    taskType &&
    [
      'control-network',
      'leveling',
      'leveling-network',
      'height-control',
      'traverse',
      'traverse-network',
      'plane-control',
      'triangulation',
      'cpiii-free-station',
      'cpiii-resection',
      'resection',
      'gnss',
      'coordinate-transform'
    ].includes(taskType)
  ) {
    const order = ['cpiii-station-check', 'survey-adjustment', 'control-network-report', 'expert-ppt']
    return order
      .map((id) => ENGINEERING_SCENARIO_CARDS.find((card) => card.id === id))
      .filter((card): card is EngineeringScenarioCard => Boolean(card && CONTROL_NETWORK_CARD_IDS.has(card.id)))
  }
  return ENGINEERING_SCENARIO_CARDS.filter((card) => MONITORING_CARD_IDS.has(card.id))
}

function capabilityLabel(item: Capability, t: TFunction, language: string): string {
  if (Object.prototype.hasOwnProperty.call(capabilityLabelKeys, item.id)) return t(capabilityLabelKeys[item.id])
  const label = engineeringProfessionalText(item.label, language)
  if (label && !/(?:\b(?:skill|tool|plugin|parser|runtime|api|json|mcp)[_.:/ -]|\bsurvey_[a-z0-9_-]+\b)/i.test(label)) return label
  return t('engineeringCapabilityCatalog')
}

function capabilityReason(reason: string, t: TFunction, language: string): string {
  const serviceReason = reason.trim().toLowerCase()
  if (Object.prototype.hasOwnProperty.call(unavailableReasonKeys, serviceReason)) return t(unavailableReasonKeys[serviceReason])
  // Keep actionable survey restrictions, but never forward unknown service
  // failures or their internal payloads to the professional work surface.
  const professional = engineeringProfessionalText(reason, language).split(/\r?\n/)
    .filter(line => !implementationDetails.test(line) && professionalRestriction.test(line))
    .join('\n').trim()
  return professional || t('engineeringCapabilityTemporarilyUnavailable')
}

export function EngineeringSkillsPanel({
  runtimeReady,
  onSelectScenario
}: {
  runtimeReady: boolean
  onSelectScenario?: (prompt: string) => void
}): ReactElement {
  const { t, i18n } = useTranslation('common')
  const isZh = i18n.language.startsWith('zh')
  const [capabilities, setCapabilities] = useState<Capability[]>([])
  const [error, setError] = useState(false)
  useEffect(() => {
    if (!runtimeReady) return
    let cancelled = false
    void rendererRuntimeClient.runtimeRequest('/v1/engineering/capabilities').then(capabilitiesResponse => {
      if (cancelled) return
      try {
        if (!capabilitiesResponse.ok) throw new Error(t('engineeringSkillsUnavailable'))
        setCapabilities((JSON.parse(capabilitiesResponse.body) as { capabilities?: Capability[] }).capabilities ?? [])
        setError(false)
      } catch { setError(true) }
    }).catch(() => { if (!cancelled) setError(true) })
    return () => { cancelled = true }
  }, [runtimeReady, t])
  return <section className="min-w-0 p-5" aria-label={t('engineeringCapabilityCatalog')}>
    <h2 className="text-[13px] font-semibold">{t('engineeringCapabilityCatalog')}</h2>
    <div className="mt-3 divide-y divide-ds-border-muted border-y border-ds-border-muted">
      {capabilities.map(item => <article key={item.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3">
        <div className="min-w-0">
          <h3 className="text-[12px] font-semibold text-ds-ink">{capabilityLabel(item, t, i18n.language)}</h3>
          {item.reason ? <p className="mt-1 whitespace-pre-line text-[11px] text-amber-700 dark:text-amber-300">{capabilityReason(item.reason, t, i18n.language)}</p> : null}
        </div>
        <span className={`shrink-0 text-[11px] font-semibold ${item.available ? 'text-green-700 dark:text-green-300' : 'text-amber-700 dark:text-amber-300'}`}>{item.available ? t('engineeringAvailable') : t('engineeringRestricted')}</span>
      </article>)}
      {error ? <p role="alert" className="py-3 text-[11px] text-red-700 dark:text-red-300">{t('engineeringSkillsUnavailable')}</p> : null}
    </div>
    {onSelectScenario ? (
      <div className="mt-5">
        <div className="mb-2.5 flex items-center gap-1.5 text-[12.5px] font-semibold text-ds-ink">
          <Sparkles className="h-3.5 w-3.5 text-accent" />
          <span>{isZh ? '专业内业作业模板（点击直接发往内业 AI 助手）' : 'Engineering Workflow Templates'}</span>
        </div>
        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {ENGINEERING_SCENARIO_CARDS.map((card) => (
            <button
              key={card.id}
              type="button"
              onClick={() => onSelectScenario(isZh ? card.promptZh : card.promptEn)}
              className="flex flex-col items-start rounded-lg border border-ds-border-muted bg-ds-card p-3 text-left transition hover:border-accent/50 hover:bg-accent/5"
            >
              <span className="text-[12px] font-semibold text-ds-ink">{isZh ? card.titleZh : card.titleEn}</span>
              <span className="mt-1 text-[11px] leading-4 text-ds-muted">{isZh ? card.descZh : card.descEn}</span>
            </button>
          ))}
        </div>
      </div>
    ) : null}
  </section>
}
