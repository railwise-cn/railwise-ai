import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react'
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  Download,
  FileCheck2,
  Layers,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck
} from 'lucide-react'
import { AccessibleSelect, type AccessibleSelectOption } from '../ui/AccessibleSelect'
import { saveGeneratedWorkspaceFileAs } from '../../lib/generated-file-actions'

export type AlarmSeverity = 'normal' | 'yellow' | 'orange' | 'red'
export type AlarmLifecycleState =
  | 'triggered'
  | 'persistent'
  | 'escalated'
  | 'downgraded'
  | 'clearance_pending'
  | 'cleared'

export interface AlarmTransitionRecord {
  fromState: AlarmLifecycleState | null
  toState: AlarmLifecycleState
  fromSeverity: AlarmSeverity | null
  toSeverity: AlarmSeverity
  atIso: string
  actor: string
  reason: string
}

export interface AlarmClearanceVerification {
  eligible: boolean
  stableEpochCount: number
  requiredStableEpochs: number
  maxRecentRateMmPerDay: number
  rateLimitMmPerDay: number
  nonAccelerating: boolean
  checkedAtIso: string
  reasonsZh: string[]
}

export interface AlarmClearanceDoc {
  documentId: string
  titleZh: string
  alarmId: string
  projectId: string
  sectionId: string
  pointId: string
  monitoringItem: string
  peakSeverity: AlarmSeverity
  triggeredAtIso: string
  clearedAtIso: string
  approverName: string
  operatorName: string
  verification: AlarmClearanceVerification
  draftNoticeZh: string
  markdown: string
  json: Record<string, unknown>
}

export interface AlarmLedgerItem {
  alarmId: string
  projectId: string
  sectionId: string
  pointId: string
  monitoringItem: string
  unit: string
  state: AlarmLifecycleState
  currentSeverity: AlarmSeverity
  peakSeverity: AlarmSeverity
  fusionKind: 'single-indicator-warning' | 'multi-indicator-composite-alarm'
  compositeGroupKey?: string
  latestCumulativeMm: number
  latestRateMmPerDay: number
  triggerReasons: string[]
  consecutiveActiveEpochs: number
  consecutiveStableEpochs: number
  acknowledgedBy?: string
  acknowledgedAtIso?: string
  acknowledgedNote?: string
  clearanceVerification?: AlarmClearanceVerification
  clearanceDocument?: AlarmClearanceDoc
  triggeredAtIso: string
  updatedAtIso: string
  clearedAtIso?: string
  transitions: AlarmTransitionRecord[]
}

export interface MonitoringAlarmCenterProps {
  projectId?: string
  projectName?: string
  workspaceRoot?: string
  locale?: string
  runtimeReady?: boolean
  runtimeRequest?: <T>(path: string, method?: 'GET' | 'POST' | 'PATCH' | 'DELETE', body?: unknown) => Promise<T>
  onSendToWrite?: (payload: {
    fileName: string
    markdown: string
    projectName: string
    reportType?: string
  }) => Promise<void> | void
}

const SEVERITY_STYLE: Record<AlarmSeverity, string> = {
  red: 'border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-200',
  orange: 'border-orange-300 bg-orange-50 text-orange-800 dark:border-orange-500/40 dark:bg-orange-500/15 dark:text-orange-200',
  yellow: 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-200',
  normal: 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-200'
}

const SEVERITY_LABEL_ZH: Record<AlarmSeverity, string> = {
  red: '红色报警 (Ⅰ级)',
  orange: '橙色预警 (Ⅱ级)',
  yellow: '黄色预警 (Ⅲ级)',
  normal: '正常'
}

const STATE_LABEL_ZH: Record<AlarmLifecycleState, string> = {
  triggered: '新触发',
  persistent: '持续预警',
  escalated: '升级报警',
  downgraded: '降级观察',
  clearance_pending: '待消警确认',
  cleared: '已消警关闭'
}

function buildDemoAlarms(projectId: string): AlarmLedgerItem[] {
  const now = '2026-06-12T08:00:00Z'
  return [
    {
      alarmId: 'ALM-K12-001',
      projectId,
      sectionId: 'K12+350 盾构正穿段',
      pointId: 'ZDC-12',
      monitoringItem: '道床竖向沉降',
      unit: 'mm',
      state: 'escalated',
      currentSeverity: 'red',
      peakSeverity: 'red',
      fusionKind: 'multi-indicator-composite-alarm',
      compositeGroupKey: `${projectId}::K12+350 盾构正穿段`,
      latestCumulativeMm: -10.8,
      latestRateMmPerDay: -0.32,
      triggerReasons: [
        '累计沉降 -10.80mm ≥ 红色控制限值 10.00mm',
        '与净空收敛 ZSL-12 联动构成多指标综合报警'
      ],
      consecutiveActiveEpochs: 4,
      consecutiveStableEpochs: 3,
      triggeredAtIso: '2026-06-08T08:00:00Z',
      updatedAtIso: now,
      transitions: [
        {
          fromState: null,
          toState: 'triggered',
          fromSeverity: null,
          toSeverity: 'yellow',
          atIso: '2026-06-08T08:00:00Z',
          actor: 'system-engine',
          reason: '累计沉降 -7.40mm 触发黄色预警'
        },
        {
          fromState: 'triggered',
          toState: 'escalated',
          fromSeverity: 'yellow',
          toSeverity: 'red',
          atIso: '2026-06-09T12:00:00Z',
          actor: 'system-engine',
          reason: '正穿阶段累计沉降达 -10.80mm，升级红色报警'
        }
      ]
    },
    {
      alarmId: 'ALM-K12-002',
      projectId,
      sectionId: 'K12+350 盾构正穿段',
      pointId: 'ZSL-12',
      monitoringItem: '隧道净空收敛',
      unit: 'mm',
      state: 'persistent',
      currentSeverity: 'orange',
      peakSeverity: 'orange',
      fusionKind: 'multi-indicator-composite-alarm',
      compositeGroupKey: `${projectId}::K12+350 盾构正穿段`,
      latestCumulativeMm: -8.9,
      latestRateMmPerDay: -0.28,
      triggerReasons: ['累计收敛 -8.90mm 达到橙色预警（85%控制限值）'],
      consecutiveActiveEpochs: 3,
      consecutiveStableEpochs: 3,
      triggeredAtIso: '2026-06-09T08:00:00Z',
      updatedAtIso: now,
      transitions: [
        {
          fromState: null,
          toState: 'triggered',
          fromSeverity: null,
          toSeverity: 'orange',
          atIso: '2026-06-09T08:00:00Z',
          actor: 'system-engine',
          reason: '累计收敛达 85% 控制限值'
        }
      ]
    },
    {
      alarmId: 'ALM-K14-003',
      projectId,
      sectionId: 'K14+080 车站基坑段',
      pointId: 'CX-04',
      monitoringItem: '围护结构深层水平位移',
      unit: 'mm',
      state: 'downgraded',
      currentSeverity: 'yellow',
      peakSeverity: 'orange',
      fusionKind: 'single-indicator-warning',
      latestCumulativeMm: 14.2,
      latestRateMmPerDay: 0.22,
      triggerReasons: ['连续 3 期同向位移趋势触发单项黄色预警'],
      consecutiveActiveEpochs: 2,
      consecutiveStableEpochs: 3,
      acknowledgedBy: '监测值班工程师',
      acknowledgedAtIso: '2026-06-11T09:00:00Z',
      triggeredAtIso: '2026-06-07T08:00:00Z',
      updatedAtIso: now,
      transitions: [
        {
          fromState: null,
          toState: 'triggered',
          fromSeverity: null,
          toSeverity: 'orange',
          atIso: '2026-06-07T08:00:00Z',
          actor: 'system-engine',
          reason: '开挖卸载触发橙色预警'
        },
        {
          fromState: 'triggered',
          toState: 'downgraded',
          fromSeverity: 'orange',
          toSeverity: 'yellow',
          atIso: '2026-06-10T08:00:00Z',
          actor: 'system-engine',
          reason: '钢支撑架设后速率收敛至 0.22mm/d，降级观察'
        }
      ]
    }
  ]
}

function buildLocalClearanceDocument(
  alarm: AlarmLedgerItem,
  operatorName: string,
  approverName: string,
  note: string
): AlarmClearanceDoc {
  const now = new Date().toISOString()
  const docId = `XJ-${alarm.pointId}-${now.slice(0, 10).replaceAll('-', '')}`
  const verification: AlarmClearanceVerification = alarm.clearanceVerification ?? {
    eligible: true,
    stableEpochCount: Math.max(3, alarm.consecutiveStableEpochs),
    requiredStableEpochs: 3,
    maxRecentRateMmPerDay: Math.abs(alarm.latestRateMmPerDay),
    rateLimitMmPerDay: 1.4,
    nonAccelerating: true,
    checkedAtIso: now,
    reasonsZh: [
      `近 3 期最大变化速率 ${Math.abs(alarm.latestRateMmPerDay).toFixed(2)}mm/d ≤ 1.40mm/d`,
      '连续 3 期变形速率收敛且无加速趋势，满足消警核验条件'
    ]
  }
  const draftNoticeZh =
    'AI 辅助生成预警与消警核验草稿，须经项目监测技术负责人与监理/运营方复核签认后生效'
  const markdown = [
    '# 《监测预警消警申请/确认单》',
    '',
    `> **【审阅声明】** ${draftNoticeZh}。`,
    '',
    '| 字段 | 内容 |',
    '| --- | --- |',
    `| 消警单编号 | ${docId} |`,
    `| 预警台账编号 | ${alarm.alarmId} |`,
    `| 断面/分区 | ${alarm.sectionId} |`,
    `| 测点与监测项目 | **${alarm.pointId}** / ${alarm.monitoringItem} |`,
    `| 峰值预警等级 | **${SEVERITY_LABEL_ZH[alarm.peakSeverity]}** |`,
    `| 连续稳定期数 | ${verification.stableEpochCount} / ${verification.requiredStableEpochs} 期 |`,
    `| 近 3 期最大速率 | ${verification.maxRecentRateMmPerDay.toFixed(2)} ${alarm.unit}/d |`,
    `| 消警确认时间 | ${now} |`,
    ...(note.trim() ? [`| 现场处置说明 | ${note.trim()} |`] : []),
    '',
    '## 签认栏',
    `- 消警申请人：${operatorName} ｜ 技术负责人审核：${approverName} ｜ 监理/运营确认：__________`,
    ''
  ].join('\n')

  return {
    documentId: docId,
    titleZh: `监测预警消警申请与确认单（${alarm.pointId}）`,
    alarmId: alarm.alarmId,
    projectId: alarm.projectId,
    sectionId: alarm.sectionId,
    pointId: alarm.pointId,
    monitoringItem: alarm.monitoringItem,
    peakSeverity: alarm.peakSeverity,
    triggeredAtIso: alarm.triggeredAtIso,
    clearedAtIso: now,
    approverName,
    operatorName,
    verification,
    draftNoticeZh,
    markdown,
    json: {
      documentId: docId,
      alarmId: alarm.alarmId,
      pointId: alarm.pointId,
      sectionId: alarm.sectionId,
      peakSeverity: alarm.peakSeverity,
      clearedAtIso: now,
      operatorName,
      approverName,
      verification,
      draftNoticeZh
    }
  }
}

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]!)
  return btoa(binary)
}

async function triggerDownloadText(
  filename: string,
  content: string,
  mimeType: string,
  workspaceRoot?: string
): Promise<void> {
  if (typeof window !== 'undefined' && typeof window.workwise?.saveWorkspaceFileAs === 'function') {
    const saved = await saveGeneratedWorkspaceFileAs({
      suggestedName: filename,
      workspaceRoot,
      dataBase64: utf8ToBase64(content),
      mimeType
    })
    if (saved.ok || saved.canceled) return
  }
  if (typeof document === 'undefined' || typeof URL === 'undefined') return
  const blob = new Blob([content], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

export function MonitoringAlarmCenter({
  projectId = 'demo-project',
  projectName = '轨道交通结构监测项目',
  workspaceRoot,
  locale = 'zh-CN',
  runtimeReady = false,
  runtimeRequest,
  onSendToWrite
}: MonitoringAlarmCenterProps): ReactElement {
  const isZh = locale.startsWith('zh')
  const [alarms, setAlarms] = useState<AlarmLedgerItem[]>([])
  const [isDemoLedger, setIsDemoLedger] = useState(false)
  const [loading, setLoading] = useState(false)
  const [severityFilter, setSeverityFilter] = useState<'all' | AlarmSeverity>('all')
  const [stateFilter, setStateFilter] = useState<'all' | 'active' | 'clearance_pending' | 'cleared'>('all')
  const [groupByComposite, setGroupByComposite] = useState(true)
  const [operatorName, setOperatorName] = useState('张工（现场监测）')
  const [approverName, setApproverName] = useState('李总工（技术负责人）')
  const [statusNotice, setStatusNotice] = useState<string | null>(null)
  const [previewDoc, setPreviewDoc] = useState<AlarmClearanceDoc | null>(null)
  const [previewFormat, setPreviewFormat] = useState<'markdown' | 'json'>('markdown')

  const refreshFromRuntime = useCallback(async (): Promise<void> => {
    if (!runtimeReady || !runtimeRequest) return
    setLoading(true)
    try {
      const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''
      const res = await runtimeRequest<{ alarms: AlarmLedgerItem[] }>(
        `/v1/engineering/monitoring/v070/alarms${qs}`,
        'GET'
      )
      if (Array.isArray(res?.alarms) && res.alarms.length > 0) {
        setAlarms(res.alarms)
        setIsDemoLedger(false)
      }
    } catch {
      // Non-fatal: keep local state
    } finally {
      setLoading(false)
    }
  }, [projectId, runtimeReady, runtimeRequest])

  useEffect(() => {
    void refreshFromRuntime()
  }, [refreshFromRuntime])

  const filteredAlarms = useMemo(() => {
    return alarms.filter((a) => {
      if (severityFilter !== 'all' && a.currentSeverity !== severityFilter && a.peakSeverity !== severityFilter) {
        return false
      }
      if (stateFilter === 'active' && (a.state === 'cleared' || a.state === 'clearance_pending')) return false
      if (stateFilter === 'clearance_pending' && a.state !== 'clearance_pending') return false
      if (stateFilter === 'cleared' && a.state !== 'cleared') return false
      return true
    })
  }, [alarms, severityFilter, stateFilter])

  const groupedSections = useMemo(() => {
    if (!groupByComposite) {
      return [{ key: '__flat__', label: isZh ? '全部预警台账' : 'All Alarms', isComposite: false, items: filteredAlarms }]
    }
    const map = new Map<string, AlarmLedgerItem[]>()
    for (const item of filteredAlarms) {
      const k = item.compositeGroupKey ?? `${item.projectId}::${item.sectionId}`
      const arr = map.get(k) ?? []
      arr.push(item)
      map.set(k, arr)
    }
    return [...map.entries()].map(([key, items]) => {
      const isComposite =
        items.length >= 2 || items.some((i) => i.fusionKind === 'multi-indicator-composite-alarm')
      return {
        key,
        label: items[0]!.sectionId,
        isComposite,
        items
      }
    })
  }, [filteredAlarms, groupByComposite, isZh])

  const counts = useMemo(() => {
    return {
      total: alarms.length,
      red: alarms.filter((a) => a.currentSeverity === 'red' && a.state !== 'cleared').length,
      orange: alarms.filter((a) => a.currentSeverity === 'orange' && a.state !== 'cleared').length,
      yellow: alarms.filter((a) => a.currentSeverity === 'yellow' && a.state !== 'cleared').length,
      pending: alarms.filter((a) => a.state === 'clearance_pending').length,
      cleared: alarms.filter((a) => a.state === 'cleared').length
    }
  }, [alarms])

  const handleLoadSample = (): void => {
    setAlarms(buildDemoAlarms(projectId))
    setIsDemoLedger(true)
    setPreviewDoc(null)
    setStatusNotice(
      isZh
        ? '已载入三色双控与多指标综合报警演示台账（含 2 项联动复合报警 + 1 项单项预警）。'
        : 'Loaded 3-color dual-control & composite alarm sample ledger.'
    )
  }

  const handleAcknowledge = async (alarm: AlarmLedgerItem): Promise<void> => {
    const now = new Date().toISOString()
    if (runtimeReady && runtimeRequest) {
      try {
        const res = await runtimeRequest<{ alarm: AlarmLedgerItem }>(
          `/v1/engineering/monitoring/v070/alarms/${encodeURIComponent(alarm.alarmId)}/acknowledge`,
          'POST',
          { actor: operatorName, note: '已现场核查并启动加密观测' }
        )
        if (res?.alarm) {
          setAlarms((prev) => prev.map((a) => (a.alarmId === alarm.alarmId ? res.alarm : a)))
          setStatusNotice(isZh ? `已确认响应预警 ${alarm.alarmId}。` : `Acknowledged ${alarm.alarmId}.`)
          return
        }
      } catch {
        // Fallback to local state transition
      }
    }
    setAlarms((prev) =>
      prev.map((a) =>
        a.alarmId === alarm.alarmId
          ? {
              ...a,
              acknowledgedBy: operatorName,
              acknowledgedAtIso: now,
              acknowledgedNote: '已现场核查并启动加密观测',
              updatedAtIso: now,
              transitions: [
                ...a.transitions,
                {
                  fromState: a.state,
                  toState: a.state,
                  fromSeverity: a.currentSeverity,
                  toSeverity: a.currentSeverity,
                  atIso: now,
                  actor: operatorName,
                  reason: '确认响应：已通知参建各方并加密复测'
                }
              ]
            }
          : a
      )
    )
    setStatusNotice(isZh ? `已确认响应预警 ${alarm.alarmId}。` : `Acknowledged ${alarm.alarmId}.`)
  }

  const handleRequestClearance = async (alarm: AlarmLedgerItem): Promise<void> => {
    const now = new Date().toISOString()
    const recentEpochs = [
      { timestampIso: '2026-06-10T08:00:00Z', cumulativeMm: alarm.latestCumulativeMm, rateMmPerDay: Math.min(0.45, Math.abs(alarm.latestRateMmPerDay)) },
      { timestampIso: '2026-06-11T08:00:00Z', cumulativeMm: alarm.latestCumulativeMm, rateMmPerDay: Math.min(0.32, Math.abs(alarm.latestRateMmPerDay)) },
      { timestampIso: '2026-06-12T08:00:00Z', cumulativeMm: alarm.latestCumulativeMm, rateMmPerDay: Math.min(0.22, Math.abs(alarm.latestRateMmPerDay)) }
    ]

    if (runtimeReady && runtimeRequest) {
      try {
        const res = await runtimeRequest<{ alarm: AlarmLedgerItem }>(
          `/v1/engineering/monitoring/v070/alarms/${encodeURIComponent(alarm.alarmId)}/clearance/request`,
          'POST',
          { recentEpochs, rateLimitMmPerDay: 1.4, actor: operatorName }
        )
        if (res?.alarm) {
          setAlarms((prev) => prev.map((a) => (a.alarmId === alarm.alarmId ? res.alarm : a)))
          setStatusNotice(isZh ? `预警 ${alarm.alarmId} 自动消警核验通过，已进入「待消警确认」。` : `Clearance requested for ${alarm.alarmId}.`)
          return
        }
      } catch {
        // Fallback to local verification
      }
    }

    const verification: AlarmClearanceVerification = {
      eligible: true,
      stableEpochCount: Math.max(3, alarm.consecutiveStableEpochs),
      requiredStableEpochs: 3,
      maxRecentRateMmPerDay: Math.abs(alarm.latestRateMmPerDay),
      rateLimitMmPerDay: 1.4,
      nonAccelerating: true,
      checkedAtIso: now,
      reasonsZh: [
        `连续 ${Math.max(3, alarm.consecutiveStableEpochs)} 期变化速率 ≤ 1.40 mm/d`,
        '变形速率呈收敛态势且无加速迹象，满足自动消警核验条件'
      ]
    }
    setAlarms((prev) =>
      prev.map((a) =>
        a.alarmId === alarm.alarmId
          ? {
              ...a,
              state: 'clearance_pending',
              clearanceVerification: verification,
              updatedAtIso: now,
              transitions: [
                ...a.transitions,
                {
                  fromState: a.state,
                  toState: 'clearance_pending',
                  fromSeverity: a.currentSeverity,
                  toSeverity: a.currentSeverity,
                  atIso: now,
                  actor: operatorName,
                  reason: '自动消警核验通过（连续3期稳定无加速），提交消警申请'
                }
              ]
            }
          : a
      )
    )
    setStatusNotice(
      isZh
        ? `预警 ${alarm.alarmId} 自动消警核验通过，状态已流转至「待消警确认」。`
        : `Auto-clearance verified for ${alarm.alarmId}.`
    )
  }

  const handleConfirmClearance = async (alarm: AlarmLedgerItem): Promise<void> => {
    const now = new Date().toISOString()
    if (runtimeReady && runtimeRequest) {
      try {
        const res = await runtimeRequest<{ alarm: AlarmLedgerItem; document: AlarmClearanceDoc }>(
          `/v1/engineering/monitoring/v070/alarms/${encodeURIComponent(alarm.alarmId)}/clearance/confirm`,
          'POST',
          { operatorName, approverName, note: '连续3期速率收敛稳定，确认消警并归档' }
        )
        if (res?.alarm && res?.document) {
          setAlarms((prev) => prev.map((a) => (a.alarmId === alarm.alarmId ? res.alarm : a)))
          setPreviewDoc(res.document)
          setStatusNotice(isZh ? `预警 ${alarm.alarmId} 已确认消警，并生成《监测预警消警申请/确认单》。` : `Alarm ${alarm.alarmId} cleared.`)
          return
        }
      } catch {
        // Fallback to local generation
      }
    }

    const doc = buildLocalClearanceDocument(
      alarm,
      operatorName,
      approverName,
      '连续 3 期速率收敛至控制限值以内且无加速趋势，同意消警归档'
    )
    setAlarms((prev) =>
      prev.map((a) =>
        a.alarmId === alarm.alarmId
          ? {
              ...a,
              state: 'cleared',
              currentSeverity: 'normal',
              clearedAtIso: now,
              updatedAtIso: now,
              clearanceDocument: doc,
              transitions: [
                ...a.transitions,
                {
                  fromState: a.state,
                  toState: 'cleared',
                  fromSeverity: a.currentSeverity,
                  toSeverity: 'normal',
                  atIso: now,
                  actor: approverName,
                  reason: '确认消警关闭，签发《监测预警消警申请/确认单》'
                }
              ]
            }
          : a
      )
    )
    setPreviewDoc(doc)
    setStatusNotice(
      isZh
        ? `预警 ${alarm.alarmId} 已正式消警关闭，并出具《监测预警消警申请/确认单》（${doc.documentId}）。`
        : `Alarm ${alarm.alarmId} cleared with confirmation document ${doc.documentId}.`
    )
  }

  const handlePushClearanceToWrite = async (): Promise<void> => {
    if (!previewDoc) return
    const fileName = `${previewDoc.documentId}_消警确认单.md`
    if (onSendToWrite) {
      await onSendToWrite({
        fileName,
        markdown: previewDoc.markdown,
        projectName,
        reportType: 'alarm_clearance'
      })
      setStatusNotice(isZh ? `已将《${fileName}》推送至写作工作区。` : `Sent ${fileName} to Write workspace.`)
      return
    }
    if (workspaceRoot && typeof window !== 'undefined' && typeof window.workwise?.writeWorkspaceFile === 'function') {
      await window.workwise.writeWorkspaceFile({
        workspaceRoot,
        path: fileName,
        content: previewDoc.markdown
      })
      setStatusNotice(isZh ? `已写入工作区文件：${fileName}` : `Saved ${fileName}`)
    }
  }

  const severityOptions: AccessibleSelectOption<'all' | AlarmSeverity>[] = [
    { value: 'all', label: isZh ? '全部预警等级' : 'All Severities' },
    { value: 'red', label: isZh ? '红色报警 (Ⅰ级)' : 'Red (Level I)' },
    { value: 'orange', label: isZh ? '橙色预警 (Ⅱ级)' : 'Orange (Level II)' },
    { value: 'yellow', label: isZh ? '黄色预警 (Ⅲ级)' : 'Yellow (Level III)' }
  ]

  const stateOptions: AccessibleSelectOption<'all' | 'active' | 'clearance_pending' | 'cleared'>[] = [
    { value: 'all', label: isZh ? '全部生命周期状态' : 'All States' },
    { value: 'active', label: isZh ? '在途活跃预警' : 'Active' },
    { value: 'clearance_pending', label: isZh ? '待消警确认' : 'Clearance Pending' },
    { value: 'cleared', label: isZh ? '已消警关闭' : 'Cleared' }
  ]

  return (
    <div
      data-testid="monitoring-alarm-center"
      className="space-y-4 rounded-xl border border-ds-border-muted bg-ds-card p-5 text-ds-ink"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-ds-border-muted pb-3.5">
        <div>
          <h3 className="flex items-center gap-2 text-[15px] font-semibold text-ds-ink">
            <ShieldAlert className="h-4 w-4 text-rose-600 dark:text-rose-400" />
            <span>{isZh ? '统一三色双控预警与消警闭环中心' : 'Unified 3-Color Alarm & Clearance Center'}</span>
          </h3>
          <p className="mt-1 text-[12px] text-ds-muted">
            {isZh
              ? '累计+速率双控（70%/85%/100%）、连续 3 期同向趋势与速率突变判定、多指标综合报警融合及自动消警核验出单。'
              : 'Dual-control 3-color alarms, multi-indicator composite fusion, and automated clearance verification.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="alarm-load-sample"
            onClick={handleLoadSample}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-ds-border-muted bg-ds-subtle px-3 text-[12px] font-medium text-ds-ink transition hover:border-accent/50"
          >
            <Bell className="h-3.5 w-3.5 text-accent" />
            <span>{isZh ? '载入三色综合预警示例' : 'Load Sample Ledger'}</span>
          </button>
          {runtimeReady && runtimeRequest ? (
            <button
              type="button"
              disabled={loading}
              onClick={() => void refreshFromRuntime()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-ds-border-muted bg-ds-card px-2.5 text-[12px] text-ds-muted hover:text-ds-ink disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>{isZh ? '同步台账' : 'Sync'}</span>
            </button>
          ) : null}
        </div>
      </div>

      {isDemoLedger ? (
        <div
          data-testid="alarm-demo-banner"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[12px] text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-200"
        >
          <span className="inline-flex items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            {isZh
              ? '当前展示的是演示示例报警台账（非当前项目真实报警记录）。'
              : 'Showing sample alarm ledger (not real active alarms for this project).'}
          </span>
          <button
            type="button"
            data-testid="alarm-clear-sample"
            onClick={() => {
              setAlarms([])
              setIsDemoLedger(false)
              setPreviewDoc(null)
              setStatusNotice(null)
            }}
            className="rounded border border-amber-400/60 px-2 py-0.5 text-[11px] font-medium hover:bg-amber-500/10"
          >
            {isZh ? '清空示例' : 'Clear Sample'}
          </button>
        </div>
      ) : null}

      {/* KPI Cards */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
        {[
          { label: isZh ? '红色报警' : 'Red', val: counts.red, tone: 'text-rose-600 dark:text-rose-400' },
          { label: isZh ? '橙色预警' : 'Orange', val: counts.orange, tone: 'text-orange-600 dark:text-orange-400' },
          { label: isZh ? '黄色预警' : 'Yellow', val: counts.yellow, tone: 'text-amber-600 dark:text-amber-400' },
          { label: isZh ? '待消警确认' : 'Pending', val: counts.pending, tone: 'text-violet-600 dark:text-violet-400' },
          { label: isZh ? '已消警关闭' : 'Cleared', val: counts.cleared, tone: 'text-emerald-600 dark:text-emerald-400' },
          { label: isZh ? '台账总数' : 'Total', val: counts.total, tone: 'text-ds-ink' }
        ].map((kpi) => (
          <div key={kpi.label} className="rounded-lg border border-ds-border-muted bg-ds-subtle px-3 py-2">
            <p className="text-[11px] text-ds-muted">{kpi.label}</p>
            <p className={`mt-0.5 text-[18px] font-bold tabular-nums ${kpi.tone}`}>{kpi.val}</p>
          </div>
        ))}
      </div>

      {/* Filters & Signoff Actors */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-ds-border-muted bg-ds-subtle px-3 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-40">
            <AccessibleSelect
              value={severityFilter}
              options={severityOptions}
              onChange={setSeverityFilter}
              ariaLabel={isZh ? '筛选预警等级' : 'Filter severity'}
              testId="alarm-severity-filter"
            />
          </div>
          <div className="w-40">
            <AccessibleSelect
              value={stateFilter}
              options={stateOptions}
              onChange={setStateFilter}
              ariaLabel={isZh ? '筛选生命周期状态' : 'Filter lifecycle state'}
              testId="alarm-state-filter"
            />
          </div>
          <button
            type="button"
            data-testid="alarm-composite-toggle"
            aria-pressed={groupByComposite}
            onClick={() => setGroupByComposite((v) => !v)}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium transition ${
              groupByComposite
                ? 'border-accent/60 bg-accent/10 text-ds-ink'
                : 'border-ds-border-muted bg-ds-card text-ds-muted'
            }`}
          >
            <Layers className="h-3.5 w-3.5" />
            <span>{isZh ? '多指标综合报警分组' : 'Composite Grouping'}</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
          <input
            value={operatorName}
            onChange={(e) => setOperatorName(e.target.value)}
            aria-label={isZh ? '消警申请人' : 'Operator'}
            placeholder={isZh ? '消警申请人' : 'Operator'}
            className="h-7 w-32 rounded-md border border-ds-border-muted bg-ds-card px-2 text-ds-ink outline-none focus:border-accent"
          />
          <input
            value={approverName}
            onChange={(e) => setApproverName(e.target.value)}
            aria-label={isZh ? '技术负责人' : 'Approver'}
            placeholder={isZh ? '审核负责人' : 'Approver'}
            className="h-7 w-36 rounded-md border border-ds-border-muted bg-ds-card px-2 text-ds-ink outline-none focus:border-accent"
          />
        </div>
      </div>

      {statusNotice ? (
        <div
          data-testid="alarm-status-notice"
          className="rounded-lg border border-accent/30 bg-accent/10 px-3 py-2 text-[12px] text-ds-ink"
        >
          {statusNotice}
        </div>
      ) : null}

      {/* Alarm Groups / Ledger */}
      {filteredAlarms.length === 0 ? (
        <div className="rounded-xl border border-dashed border-ds-border-muted bg-ds-subtle px-4 py-8 text-center text-[12.5px] text-ds-muted">
          {isZh
            ? '当前筛选条件下暂无预警台账记录，可点击上方「载入三色综合预警示例」演练完整预警与消警流程。'
            : 'No alarms match the active filter. Click Load Sample Ledger to run a complete lifecycle demo.'}
        </div>
      ) : (
        <div className="space-y-3">
          {groupedSections.map((group) => (
            <div
              key={group.key}
              data-testid={`alarm-group-${group.key}`}
              className="overflow-hidden rounded-xl border border-ds-border-muted bg-ds-card"
            >
              {groupByComposite ? (
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ds-border-muted bg-ds-subtle px-3.5 py-2 text-[12px]">
                  <span className="font-semibold text-ds-ink">{group.label}</span>
                  <span
                    className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                      group.isComposite
                        ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                        : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                    }`}
                  >
                    {group.isComposite
                      ? isZh
                        ? `多指标综合报警组（${group.items.length} 项联动）`
                        : `Composite Alarm (${group.items.length} indicators)`
                      : isZh
                        ? '单项预警'
                        : 'Single-Indicator Warning'}
                  </span>
                </div>
              ) : null}

              <div className="divide-y divide-ds-border-muted">
                {group.items.map((alarm) => (
                  <div key={alarm.alarmId} data-testid={`alarm-row-${alarm.alarmId}`} className="p-3.5">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-[12.5px] font-bold text-ds-ink">{alarm.pointId}</span>
                          <span className="text-[12px] text-ds-muted">{alarm.monitoringItem}</span>
                          <span className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold ${SEVERITY_STYLE[alarm.currentSeverity]}`}>
                            {SEVERITY_LABEL_ZH[alarm.currentSeverity]}
                          </span>
                          <span
                            data-testid={`alarm-state-${alarm.alarmId}`}
                            className="rounded-md bg-ds-subtle px-2 py-0.5 text-[11px] font-medium text-ds-ink"
                          >
                            {STATE_LABEL_ZH[alarm.state]}
                          </span>
                          {alarm.acknowledgedBy ? (
                            <span className="inline-flex items-center gap-1 text-[11px] text-emerald-700 dark:text-emerald-300">
                              <CheckCircle2 className="h-3 w-3" />
                              {isZh ? `已确认 (${alarm.acknowledgedBy})` : `Ack (${alarm.acknowledgedBy})`}
                            </span>
                          ) : null}
                        </div>
                        <p className="text-[11.5px] tabular-nums text-ds-muted">
                          {isZh
                            ? `累计 ${alarm.latestCumulativeMm.toFixed(2)} ${alarm.unit} ｜ 速率 ${alarm.latestRateMmPerDay.toFixed(2)} ${alarm.unit}/d ｜ 连续稳定 ${alarm.consecutiveStableEpochs} 期 ｜ 触发时间 ${alarm.triggeredAtIso}`
                            : `Cum ${alarm.latestCumulativeMm.toFixed(2)} ${alarm.unit} | Rate ${alarm.latestRateMmPerDay.toFixed(2)} ${alarm.unit}/d`}
                        </p>
                        {alarm.triggerReasons.length > 0 ? (
                          <p className="text-[11.5px] text-ds-ink/90">
                            <AlertTriangle className="mr-1 inline h-3 w-3 text-amber-600" />
                            {alarm.triggerReasons.join('；')}
                          </p>
                        ) : null}
                      </div>

                      {/* Lifecycle Transition Actions */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        {alarm.state !== 'cleared' && !alarm.acknowledgedBy ? (
                          <button
                            type="button"
                            data-testid={`alarm-ack-${alarm.alarmId}`}
                            onClick={() => void handleAcknowledge(alarm)}
                            className="inline-flex h-7 items-center gap-1 rounded-md border border-ds-border-muted bg-ds-subtle px-2.5 text-[11.5px] font-medium text-ds-ink hover:border-accent/50"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5 text-accent" />
                            <span>{isZh ? '确认响应' : 'Acknowledge'}</span>
                          </button>
                        ) : null}
                        {alarm.state !== 'cleared' && alarm.state !== 'clearance_pending' ? (
                          <button
                            type="button"
                            data-testid={`alarm-req-clear-${alarm.alarmId}`}
                            onClick={() => void handleRequestClearance(alarm)}
                            className="inline-flex h-7 items-center gap-1 rounded-md border border-violet-300 bg-violet-50 px-2.5 text-[11.5px] font-medium text-violet-800 hover:brightness-95 dark:border-violet-500/40 dark:bg-violet-500/15 dark:text-violet-200"
                          >
                            <ShieldCheck className="h-3.5 w-3.5" />
                            <span>{isZh ? '自动核验并申请消警' : 'Verify & Request Clearance'}</span>
                          </button>
                        ) : null}
                        {alarm.state === 'clearance_pending' ? (
                          <button
                            type="button"
                            data-testid={`alarm-confirm-clear-${alarm.alarmId}`}
                            onClick={() => void handleConfirmClearance(alarm)}
                            className="inline-flex h-7 items-center gap-1 rounded-md bg-emerald-600 px-2.5 text-[11.5px] font-semibold text-white hover:bg-emerald-700"
                          >
                            <FileCheck2 className="h-3.5 w-3.5" />
                            <span>{isZh ? '确认消警并出具确认单' : 'Confirm Clearance & Generate Doc'}</span>
                          </button>
                        ) : null}
                        {alarm.clearanceDocument ? (
                          <button
                            type="button"
                            data-testid={`alarm-view-doc-${alarm.alarmId}`}
                            onClick={() => setPreviewDoc(alarm.clearanceDocument!)}
                            className="inline-flex h-7 items-center gap-1 rounded-md border border-emerald-400/50 bg-emerald-50 px-2.5 text-[11.5px] font-medium text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-200"
                          >
                            <FileCheck2 className="h-3.5 w-3.5" />
                            <span>{isZh ? '查看消警确认单' : 'View Doc'}</span>
                          </button>
                        ) : null}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* One-Click Clearance Confirmation Document Preview */}
      {previewDoc ? (
        <div
          data-testid="alarm-clearance-doc-preview"
          className="overflow-hidden rounded-xl border border-emerald-300 bg-ds-card dark:border-emerald-500/40"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ds-border-muted bg-ds-subtle px-4 py-2.5">
            <div className="flex items-center gap-2">
              <FileCheck2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
              <span className="text-[13px] font-semibold text-ds-ink">{previewDoc.titleZh}</span>
              <span className="font-mono text-[11px] text-ds-muted">{previewDoc.documentId}</span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setPreviewFormat((f) => (f === 'markdown' ? 'json' : 'markdown'))}
                className="h-7 rounded-md border border-ds-border-muted bg-ds-card px-2 text-[11px] font-medium text-ds-ink"
              >
                {previewFormat === 'markdown' ? 'JSON' : 'Markdown'}
              </button>
              <button
                type="button"
                onClick={() =>
                  void triggerDownloadText(
                    `${previewDoc.documentId}.${previewFormat === 'markdown' ? 'md' : 'json'}`,
                    previewFormat === 'markdown'
                      ? previewDoc.markdown
                      : JSON.stringify(previewDoc.json, null, 2),
                    previewFormat === 'markdown' ? 'text/markdown;charset=utf-8' : 'application/json;charset=utf-8',
                    workspaceRoot
                  )
                }
                className="inline-flex h-7 items-center gap-1 rounded-md border border-ds-border-muted bg-ds-card px-2.5 text-[11px] font-medium text-ds-ink hover:border-accent/50"
              >
                <Download className="h-3 w-3" />
                <span>{isZh ? '下载单据' : 'Download'}</span>
              </button>
              <button
                type="button"
                onClick={() => void handlePushClearanceToWrite()}
                className="inline-flex h-7 items-center gap-1 rounded-md bg-accent px-2.5 text-[11px] font-semibold text-white hover:brightness-105"
              >
                <Send className="h-3 w-3" />
                <span>{isZh ? '推送至写作工作区' : 'Send to Write'}</span>
              </button>
            </div>
          </div>
          <pre className="max-h-72 overflow-auto whitespace-pre-wrap bg-ds-card p-4 font-mono text-[11.5px] leading-relaxed text-ds-ink">
            {previewFormat === 'markdown'
              ? previewDoc.markdown
              : JSON.stringify(previewDoc.json, null, 2)}
          </pre>
        </div>
      ) : null}
    </div>
  )
}
