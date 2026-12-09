import {
  useMemo,
  useState,
  type DragEvent as ReactDragEvent,
  type ReactElement
} from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  ClipboardCopy,
  Compass,
  Download,
  FileJson,
  FileWarning,
  Layers,
  Plus,
  Send,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  WifiOff,
  Wrench,
  XCircle
} from 'lucide-react'
import { AccessibleSelect, type AccessibleSelectOption } from '../ui/AccessibleSelect'
import {
  OFFLINE_FIELD_PACKET_SCHEMA_VERSION,
  OFFLINE_FIELD_RETURN_KIND,
  buildOfflineFieldPacket,
  parseStakeoutPointsCsv,
  signOfflineFieldReturnPacket,
  verifyAndIngestOfflineReturnPacket,
  type BuiltOfflineFieldPacket,
  type OfflineFieldLineType,
  type OfflineFieldMonitoringGrade
} from '../../../../../kun/src/engineering/survey-offline-field-packet'

export type SurveyFieldGuidanceTabId =
  | 'calibration'
  | 'rapid-qc'
  | 'burial-alias'
  | 'work-order'
  | 'offline-packet'

type LevelGradeOption = 'grade-1' | 'grade-2' | 'monitoring-2' | 'grade-3' | 'grade-4'
type TpsGradeOption = '0.5sec' | '1sec' | '2sec'
type RapidMode = 'raw' | 'tps-structured' | 'leveling-structured'
type WorkOrderPriority = 'P0-紧急' | 'P1-高' | 'P2-常规'

export type InstrumentCertRow = {
  id: string
  instrumentId: string
  instrumentName: string
  model: string
  certificateNo: string
  validUntilIso: string
}

export type WorkOrderItemRow = {
  id: string
  stationId: string
  backsightIds: string
  targetIds: string
  reasonZh: string
  requiredTolerance: string
  priority: WorkOrderPriority
}

export type SurveyFieldGuidancePanelProps = {
  projectName?: string
  workspaceRoot?: string
  initialTab?: SurveyFieldGuidanceTabId
  referenceDateIso?: string
  onPushWorkOrder?: (payload: {
    workOrderId: string
    markdownText: string
    imCardSummary: string
  }) => Promise<{ ok: boolean; message?: string } | void>
}

const ARCSEC_PER_RADIAN = 206_264.806

const LEVEL_GRADE_OPTIONS: ReadonlyArray<AccessibleSelectOption<LevelGradeOption>> = [
  { value: 'grade-1', label: '一等水准（|i| ≤ 15″）' },
  { value: 'grade-2', label: '二等水准（|i| ≤ 15″）' },
  { value: 'monitoring-2', label: '监测Ⅱ级水准（|i| ≤ 15″）' },
  { value: 'grade-3', label: '三等水准（|i| ≤ 20″）' },
  { value: 'grade-4', label: '四等水准（|i| ≤ 20″）' }
]

const TPS_GRADE_OPTIONS: ReadonlyArray<AccessibleSelectOption<TpsGradeOption>> = [
  { value: '0.5sec', label: '0.5″级全站仪（2C ≤ 6″）' },
  { value: '1sec', label: '1″级全站仪（2C ≤ 9″）' },
  { value: '2sec', label: '2″级 / 精密导线（2C ≤ 13″）' }
]

const RAPID_MODE_OPTIONS: ReadonlyArray<AccessibleSelectOption<RapidMode>> = [
  { value: 'raw', label: '粘贴/拖入单站手簿 (.gsi / .m5 / .dat / .suc)' },
  { value: 'tps-structured', label: '结构化全站仪单站快检' },
  { value: 'leveling-structured', label: '结构化水准单站快检' }
]

const PRIORITY_OPTIONS: ReadonlyArray<AccessibleSelectOption<WorkOrderPriority>> = [
  { value: 'P0-紧急', label: 'P0-紧急（停站补测/预警核查）' },
  { value: 'P1-高', label: 'P1-高（当班复测销项）' },
  { value: 'P2-常规', label: 'P2-常规（次周期复核）' }
]

const OFFLINE_LINE_TYPE_OPTIONS: ReadonlyArray<AccessibleSelectOption<OfflineFieldLineType>> = [
  { value: 'metro-underground', label: '地铁地下盾构/暗挖区间（GB/T 50308 / GB 50911）' },
  { value: 'hsr-tunnel', label: '高铁深埋/长大隧道（TB 10601 / TB 10101）' },
  { value: 'hsr-ballastless', label: '高铁无砟轨道 CPIII（TB 10601）' },
  { value: 'metro-elevated', label: '地铁高架桥梁/地面区间（CJJ/T 202）' },
  { value: 'railway-tunnel', label: '普速/市域铁路长大隧道（TB 10101）' },
  { value: 'foundation-pit', label: '邻近轨交深基坑保护区（GB 50497 / CJJ/T 202）' }
]

const OFFLINE_GRADE_OPTIONS: ReadonlyArray<AccessibleSelectOption<OfflineFieldMonitoringGrade>> = [
  { value: 'monitoring-2', label: '监测Ⅱ级水准（|i| ≤ 15″ · ±0.3√n）' },
  { value: 'grade-1', label: '国家一等水准 / 一级监测（|i| ≤ 15″）' },
  { value: 'grade-2', label: '国家二等水准 / 二级监测（|i| ≤ 15″）' },
  { value: 'hsr-cpiii', label: '高铁 CPIII 精密控制网（TB 10601）' },
  { value: 'metro-precision', label: '城市轨道交通精密导线与二等水准' },
  { value: 'grade-3', label: '三等水准 / 三级监测（|i| ≤ 20″）' }
]

const DEFAULT_OFFLINE_STAKEOUT_CSV = [
  '点号,X北坐标(m),Y东坐标(m),设计高程(m),备注',
  'ZDC-01,3345120.452,512340.128,12.450,左线道床沉降点',
  'ZSL-01,3345150.105,512341.004,15.820,拱顶收敛断面'
].join('\n')

const SAMPLE_RETURN_PHOTO_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

const DEFAULT_SAFETY_CHECKLIST = [
  '核查作业班组请销点/轨行区或保护区进场许可，穿戴反光背心及安全帽。',
  '开测前确认仪器检定证书在有效期内，完成水准仪 i 角或全站仪 2C/指标差自检。',
  '检查三脚架脚尖踩实与强制对中基座锁紧状态，严禁仪器在未确认快检通过前迁站。',
  '复测原始手簿（.gsi / .m5 / .suc）及现场标志点照片须当场回传内业复核闭环。'
]

function parseNumberList(raw: string): number[] {
  return raw
    .split(/[,，\s;；]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map(Number)
    .filter((n) => Number.isFinite(n))
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function parseUtcDayMs(iso: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim())
  if (!match) return null
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
}

type RapidCheckOutput = {
  verdict: 'PASS' | 'WARN' | 'REMEASURE'
  detectedFormat: string
  stationLabel: string
  checks: Array<{ labelZh: string; measured: string; limit: string; status: 'PASS' | 'WARN' | 'FAIL' }>
  failedChecks: string[]
  operatorInstructionZh: string
  suggestedOrderItem?: Omit<WorkOrderItemRow, 'id'>
}

function parseRawSingleStationBrowser(
  rawText: string,
  fileName: string,
  tpsGrade: TpsGradeOption,
  levelGrade: LevelGradeOption
): RapidCheckOutput {
  const trimmed = rawText.trim()
  if (!trimmed) {
    return {
      verdict: 'REMEASURE',
      detectedFormat: '未输入内容',
      stationLabel: fileName || '单测站',
      checks: [],
      failedChecks: ['未输入单站手簿原文'],
      operatorInstructionZh: '请粘贴或拖入单站 .gsi / .m5 / .dat / .suc 原始手簿片段后执行快检。'
    }
  }

  const levelLimitImb = levelGrade === 'grade-1' ? 0.5 : levelGrade === 'grade-2' || levelGrade === 'monitoring-2' ? 1.0 : 2.0
  const levelLimitSight = levelGrade === 'grade-1' ? 30 : levelGrade === 'grade-2' || levelGrade === 'monitoring-2' ? 50 : 75
  const levelLimitDh = levelGrade === 'grade-1' ? 0.3 : levelGrade === 'grade-2' || levelGrade === 'monitoring-2' ? 0.5 : 1.5
  const twoCLimit = tpsGrade === '0.5sec' ? 6 : tpsGrade === '1sec' ? 9 : 13

  // 1. Trimble DiNi03 M5 pipe format
  if (/For\s+M5\s*\||\|KD1\s+/i.test(trimmed)) {
    const rbReadings: number[] = []
    const rfReadings: number[] = []
    const rbDists: number[] = []
    const rfDists: number[] = []
    let bsId = 'BS'
    let fsId = 'FS'
    for (const line of trimmed.split(/\r?\n/)) {
      const kdMatch = /\|KD1\s+(\S+)/i.exec(line)
      const rbMatch = /\|Rb\s+([+-]?\d+(?:\.\d+)?)/i.exec(line)
      const rfMatch = /\|Rf\s+([+-]?\d+(?:\.\d+)?)/i.exec(line)
      const hdMatch = /\|HD\s+([+-]?\d+(?:\.\d+)?)/i.exec(line)
      if (rbMatch) {
        if (kdMatch) bsId = kdMatch[1]!
        rbReadings.push(Number(rbMatch[1]))
        if (hdMatch) rbDists.push(Number(hdMatch[1]))
      } else if (rfMatch) {
        if (kdMatch) fsId = kdMatch[1]!
        rfReadings.push(Number(rfMatch[1]))
        if (hdMatch) rfDists.push(Number(hdMatch[1]))
      }
    }
    const bsDist = rbDists.length ? rbDists.reduce((a, b) => a + b, 0) / rbDists.length : 0
    const fsDist = rfDists.length ? rfDists.reduce((a, b) => a + b, 0) / rfDists.length : 0
    const maxSight = Math.max(bsDist, fsDist)
    const imb = Math.abs(bsDist - fsDist)
    const dhDiffMm =
      rbReadings.length >= 2 && rfReadings.length >= 2
        ? Math.abs((rbReadings[0]! - rfReadings[0]!) - (rbReadings[1]! - rfReadings[1]!)) * 1000
        : undefined
    return buildLevelingRapidOutput(
      `Trimble DiNi03 (${fileName || 'station.m5'})`,
      `第 1 测站 (${bsId}→${fsId})`,
      bsId,
      fsId,
      maxSight,
      imb,
      dhDiffMm,
      levelLimitSight,
      levelLimitImb,
      levelLimitDh
    )
  }

  // 2. Leica GSI digital leveling (WI331/WI332/WI335/WI336)
  if (/\b33[1256]\.\./.test(trimmed)) {
    const rbDists: number[] = []
    const rfDists: number[] = []
    const rbReads: number[] = []
    const rfReads: number[] = []
    let bsId = 'BM01'
    let fsId = 'P01'
    for (const line of trimmed.split(/\r?\n/)) {
      const ptMatch = /^11\d{4}\+0*([^\s]+)/.exec(line.trim())
      const w32 = /\b32\.\.\.\d([+-]\d+)/.exec(line)
      const distM = w32 ? Math.abs(Number(w32[1])) / 1000 : 0
      const w331 = /\b331\.\.\d([+-]\d+)/.exec(line)
      const w335 = /\b335\.\.\d([+-]\d+)/.exec(line)
      const w332 = /\b332\.\.\d([+-]\d+)/.exec(line)
      const w336 = /\b336\.\.\d([+-]\d+)/.exec(line)
      if (w331 || w335) {
        if (ptMatch) bsId = ptMatch[1]!
        rbReads.push(Number((w331 ?? w335)![1]) / 100_000)
        if (distM > 0) rbDists.push(distM)
      }
      if (w332 || w336) {
        if (ptMatch) fsId = ptMatch[1]!
        rfReads.push(Number((w332 ?? w336)![1]) / 100_000)
        if (distM > 0) rfDists.push(distM)
      }
    }
    const bsDist = rbDists.length ? rbDists.reduce((a, b) => a + b, 0) / rbDists.length : 0
    const fsDist = rfDists.length ? rfDists.reduce((a, b) => a + b, 0) / rfDists.length : 0
    const dhDiffMm =
      rbReads.length >= 2 && rfReads.length >= 2
        ? Math.abs((rbReads[0]! - rfReads[0]!) - (rbReads[1]! - rfReads[1]!)) * 1000
        : undefined
    return buildLevelingRapidOutput(
      `Leica DNA03/LS15 数字水准 (${fileName || 'station.gsi'})`,
      `第 1 测站 (${bsId}→${fsId})`,
      bsId,
      fsId,
      Math.max(bsDist, fsDist),
      Math.abs(bsDist - fsDist),
      dhDiffMm,
      levelLimitSight,
      levelLimitImb,
      levelLimitDh
    )
  }

  // 3. Leica TPS GSI (WI21 / WI22) or .suc multi-round
  if (/\b21\.\./.test(trimmed) || /\.suc$/i.test(fileName) || /2C\s*[:=]/i.test(trimmed)) {
    const stMatch = /^11\d{4}\+0*([^\s]+)/m.exec(trimmed)
    const stationId = stMatch?.[1] || fileName.replace(/\.[^.]+$/, '') || 'ST-01'
    // Extract explicit 2C or compute from Face I / Face II WI21 pairs
    const twoCValues: number[] = []
    const hzByTarget = new Map<string, number[]>()
    for (const line of trimmed.split(/\r?\n/)) {
      const explicit2c = /2C\s*[:=]\s*([+-]?\d+(?:\.\d+)?)/i.exec(line)
      if (explicit2c) twoCValues.push(Number(explicit2c[1]))
      const pt = /^11\d{4}\+0*([^\s]+)/.exec(line.trim())
      const w21 = /\b21\.\.04([+-]\d{8})/.exec(line)
      if (pt && w21) {
        const raw = Math.abs(Number(w21[1]))
        const deg = Math.floor(raw / 100_000)
        const min = Math.floor((raw % 100_000) / 1_000)
        const sec = (raw % 1_000) / 10
        const degVal = deg + min / 60 + sec / 3600
        const arr = hzByTarget.get(pt[1]!) ?? []
        arr.push(degVal)
        hzByTarget.set(pt[1]!, arr)
      }
    }
    if (twoCValues.length === 0) {
      for (const arr of hzByTarget.values()) {
        for (let i = 0; i + 1 < arr.length; i += 2) {
          let diffDeg = arr[i]! - (arr[i + 1]! - 180)
          while (diffDeg > 180) diffDeg -= 360
          while (diffDeg < -180) diffDeg += 360
          twoCValues.push(diffDeg * 3600)
        }
      }
    }
    const twoCSpread = twoCValues.length >= 2
      ? roundTo(Math.max(...twoCValues) - Math.min(...twoCValues), 2)
      : twoCValues.length === 1
        ? roundTo(Math.abs(twoCValues[0]!), 2)
        : 0
    const status: 'PASS' | 'WARN' | 'FAIL' =
      twoCSpread > twoCLimit ? 'FAIL' : twoCSpread >= twoCLimit * 0.8 ? 'WARN' : 'PASS'
    const failedChecks =
      status === 'FAIL' ? [`${stationId} 2C 互差 ${twoCSpread.toFixed(1)}″ 超限（限差 ${twoCLimit}″）`] : []
    return {
      verdict: status === 'FAIL' ? 'REMEASURE' : status,
      detectedFormat: /\.suc$/i.test(fileName) ? '全站仪多测回手簿 (.suc)' : 'Leica 全站仪手簿 (.gsi)',
      stationLabel: stationId,
      checks: [
        {
          labelZh: `${stationId} 2C 互差`,
          measured: `${twoCSpread.toFixed(2)}″`,
          limit: `${twoCLimit}″`,
          status
        }
      ],
      failedChecks,
      operatorInstructionZh:
        status === 'FAIL'
          ? `${stationId} 测站 2C 互差 ${twoCSpread.toFixed(1)}″ 超限（限差 ${twoCLimit}″），请保持仪架不动，立即补测当前测回！`
          : status === 'WARN'
            ? `${stationId} 测站 2C 互差 ${twoCSpread.toFixed(1)}″ 接近限差（${twoCLimit}″），建议复核照准后再迁站。`
            : `${stationId} 测站检验全部合格（2C 互差 ${twoCSpread.toFixed(1)}″ ≤ ${twoCLimit}″），可迁站继续观测。`,
      ...(status === 'FAIL'
        ? {
            suggestedOrderItem: {
              stationId,
              backsightIds: [...hzByTarget.keys()].slice(0, 1).join(', '),
              targetIds: [...hzByTarget.keys()].slice(1).join(', '),
              reasonZh: `2C 互差 ${twoCSpread.toFixed(1)}″ 超限`,
              requiredTolerance: `2C 互差 ≤ ${twoCLimit}″`,
              priority: 'P0-紧急' as WorkOrderPriority
            }
          }
        : {})
    }
  }

  return {
    verdict: 'REMEASURE',
    detectedFormat: '未识别格式',
    stationLabel: fileName || '单测站',
    checks: [],
    failedChecks: ['未识别的手簿文本格式，请确认包含 Leica GSI / Trimble M5 / 全站仪多测回字段'],
    operatorInstructionZh: '暂未识别手簿原文格式，请粘贴完整 Leica .gsi、Trimble .m5/.dat 或切换至结构化单站读数快检。'
  }
}

function buildLevelingRapidOutput(
  detectedFormat: string,
  stationLabel: string,
  bsId: string,
  fsId: string,
  maxSightM: number,
  imbalanceM: number,
  dhDiffMm: number | undefined,
  limitSightM: number,
  limitImbM: number,
  limitDhMm: number
): RapidCheckOutput {
  const checks: RapidCheckOutput['checks'] = []
  const failedChecks: string[] = []
  let firstInstruction = ''

  const sightStatus = maxSightM > limitSightM ? 'FAIL' : maxSightM >= limitSightM * 0.8 ? 'WARN' : 'PASS'
  checks.push({
    labelZh: '最大视线长度',
    measured: `${maxSightM.toFixed(2)} m`,
    limit: `${limitSightM} m`,
    status: sightStatus
  })
  if (sightStatus === 'FAIL') {
    const msg = `${stationLabel} 视线长 ${maxSightM.toFixed(2)} m 超限（限差 ${limitSightM} m）`
    failedChecks.push(msg)
    firstInstruction ||= `${msg}，请缩短测站间距后重测本站！`
  }

  const imbStatus = imbalanceM > limitImbM ? 'FAIL' : imbalanceM >= limitImbM * 0.8 ? 'WARN' : 'PASS'
  checks.push({
    labelZh: '前后视距差',
    measured: `${imbalanceM.toFixed(2)} m`,
    limit: `${limitImbM.toFixed(1)} m`,
    status: imbStatus
  })
  if (imbStatus === 'FAIL') {
    const msg = `${stationLabel} 前后视距差 ${imbalanceM.toFixed(2)} m 超限（限差 ${limitImbM.toFixed(1)} m）`
    failedChecks.push(msg)
    firstInstruction ||= `${msg}，请调整测站位置平衡前后视距后重测本站！`
  }

  if (dhDiffMm !== undefined) {
    const dhStatus = dhDiffMm > limitDhMm ? 'FAIL' : dhDiffMm >= limitDhMm * 0.8 ? 'WARN' : 'PASS'
    checks.push({
      labelZh: '两次观测高差之差',
      measured: `${dhDiffMm.toFixed(2)} mm`,
      limit: `${limitDhMm.toFixed(1)} mm`,
      status: dhStatus
    })
    if (dhStatus === 'FAIL') {
      const msg = `${stationLabel} 两次高差之差 ${dhDiffMm.toFixed(2)} mm 超限（限差 ${limitDhMm.toFixed(1)} mm）`
      failedChecks.push(msg)
      firstInstruction ||= `${msg}，请保持尺垫不动立即重测本站！`
    }
  }

  const hasWarn = checks.some((c) => c.status === 'WARN')
  const verdict = failedChecks.length > 0 ? 'REMEASURE' : hasWarn ? 'WARN' : 'PASS'
  return {
    verdict,
    detectedFormat,
    stationLabel,
    checks,
    failedChecks,
    operatorInstructionZh:
      verdict === 'REMEASURE'
        ? firstInstruction
        : verdict === 'WARN'
          ? `${stationLabel} 全部检验合格，部分指标接近限差 80%，下站请注意平衡前后视距。`
          : `${stationLabel} 水准限差全部合格，可正常迁站继续推进。`,
    ...(verdict === 'REMEASURE'
      ? {
          suggestedOrderItem: {
            stationId: stationLabel,
            backsightIds: bsId,
            targetIds: fsId,
            reasonZh: failedChecks[0] ?? '水准单站限差超限',
            requiredTolerance: `前后视距差 ≤ ${limitImbM} m，高差之差 ≤ ${limitDhMm} mm`,
            priority: 'P1-高' as WorkOrderPriority
          }
        }
      : {})
  }
}

export function SurveyFieldGuidancePanel({
  projectName = '城市轨道交通结构变形监测项目',
  initialTab = 'calibration',
  referenceDateIso,
  onPushWorkOrder
}: SurveyFieldGuidancePanelProps): ReactElement {
  const [activeTab, setActiveTab] = useState<SurveyFieldGuidanceTabId>(initialTab)
  const effectiveRefDate = referenceDateIso ?? new Date().toISOString().slice(0, 10)

  // --- Tab 1: Calibration & Certificates ---
  const [a1Mm, setA1Mm] = useState('1520.4')
  const [b1Mm, setB1Mm] = useState('1310.2')
  const [a2Mm, setA2Mm] = useState('1605.0')
  const [b2Mm, setB2Mm] = useState('1396.0')
  const [iDistM, setIDistM] = useState('50')
  const [prevIArcsec, setPrevIArcsec] = useState('3.2')
  const [levelGrade, setLevelGrade] = useState<LevelGradeOption>('monitoring-2')

  const [tpsGrade, setTpsGrade] = useState<TpsGradeOption>('1sec')
  const [rounds2cText, setRounds2cText] = useState('-2.1, 1.4, 3.2, -1.0')
  const [vertIndexText, setVertIndexText] = useState('-1.5, 0.5, 2.0')
  const [edmMeasuredM, setEdmMeasuredM] = useState('100.0012')
  const [edmBaselineM, setEdmBaselineM] = useState('100.0000')
  const [prismRepeatText, setPrismRepeatText] = useState('100001.10, 100001.20, 100001.35')
  const [prismInterchangeText, setPrismInterchangeText] = useState('100001.00, 100001.40')

  const [certs, setCerts] = useState<InstrumentCertRow[]>([
    {
      id: 'cert-1',
      instrumentId: 'LVL-01',
      instrumentName: 'Leica LS15 电子水准仪',
      model: 'LS15',
      certificateNo: 'JL-2026-0812',
      validUntilIso: '2026-12-31'
    },
    {
      id: 'cert-2',
      instrumentId: 'TPS-01',
      instrumentName: 'Leica TS16 全站仪',
      model: 'TS16 1"',
      certificateNo: 'JL-2026-0309',
      validUntilIso: '2026-06-15'
    }
  ])
  const [newCertName, setNewCertName] = useState('')
  const [newCertId, setNewCertId] = useState('')
  const [newCertValidUntil, setNewCertValidUntil] = useState('2026-12-31')

  // --- Tab 2: Rapid Field QC ---
  const [rapidMode, setRapidMode] = useState<RapidMode>('tps-structured')
  const [rawFieldText, setRawFieldText] = useState('')
  const [rawFileName, setRawFileName] = useState('station.gsi')
  const [tpsStationId, setTpsStationId] = useState('第 2 测站')
  const [tpsRoundNo, setTpsRoundNo] = useState('2')
  const [tpsTwoCSpread, setTpsTwoCSpread] = useState('14.5')
  const [tpsIndexSpread, setTpsIndexSpread] = useState('4.2')
  const [tpsZeroClosure, setTpsZeroClosure] = useState('3.5')
  const [tpsRapidGrade, setTpsRapidGrade] = useState<TpsGradeOption>('2sec')
  const [lvlBsId, setLvlBsId] = useState('BM01')
  const [lvlFsId, setLvlFsId] = useState('DB-05')
  const [lvlBsDist, setLvlBsDist] = useState('25.2')
  const [lvlFsDist, setLvlFsDist] = useState('27.0')
  const [lvlDhDiff, setLvlDhDiff] = useState('0.42')
  const [rapidCopyMessage, setRapidCopyMessage] = useState('')

  // --- Tab 3: Burial Acceptance & Alias Continuity ---
  const [initPointId, setInitPointId] = useState('DB-01')
  const [initReadingsText, setInitReadingsText] = useState('1250.20, 1250.55, 1250.75')
  const [initMaxRangeMm, setInitMaxRangeMm] = useState('1.0')
  const [burialStable, setBurialStable] = useState(true)
  const [burialPhoto, setBurialPhoto] = useState(true)
  const [burialSketch, setBurialSketch] = useState(true)
  const [burialCap, setBurialCap] = useState(true)
  const [burialNote, setBurialNote] = useState('道床右侧距轨面 0.35 m，强制标志安装牢固，已拍摄近远景照片。')

  const [origPointId, setOrigPointId] = useState('JC-08')
  const [replPointId, setReplPointId] = useState('JC-08R')
  const [lastCumMm, setLastCumMm] = useState('-12.40')
  const [newInitMm, setNewInitMm] = useState('1500.20')
  const [newCurrMm, setNewCurrMm] = useState('1498.70')

  // --- Tab 4: Re-Measurement Work Order ---
  const [orderProjectName, setOrderProjectName] = useState(projectName)
  const [orderItems, setOrderItems] = useState<WorkOrderItemRow[]>([
    {
      id: 'item-1',
      stationId: '第 2 测站',
      backsightIds: 'BM-01',
      targetIds: 'DB-05, DB-06',
      reasonZh: '第 2 测回 2C 互差 14.5″ 超限',
      requiredTolerance: '2C 互差 ≤ 13″',
      priority: 'P0-紧急'
    }
  ])
  const [draftStationId, setDraftStationId] = useState('')
  const [draftBacksights, setDraftBacksights] = useState('')
  const [draftTargets, setDraftTargets] = useState('')
  const [draftReason, setDraftReason] = useState('')
  const [draftTolerance, setDraftTolerance] = useState('2C 互差 ≤ 13″')
  const [draftPriority, setDraftPriority] = useState<WorkOrderPriority>('P1-高')
  const [orderActionFeedback, setOrderActionFeedback] = useState('')
  const [pushingOrder, setPushingOrder] = useState(false)

  // --- Tab 5: Offline Tunnel Field Companion Packet ---
  const [offlineShiftName, setOfflineShiftName] = useState(`${effectiveRefDate} 夜班天窗点 #1`)
  const [offlineTunnelSection, setOfflineTunnelSection] = useState('K12+300~K13+100 左线盾构区间')
  const [offlineOperatorName, setOfflineOperatorName] = useState('张工')
  const [offlineLineType, setOfflineLineType] = useState<OfflineFieldLineType>('metro-underground')
  const [offlineMonitoringGrade, setOfflineMonitoringGrade] = useState<OfflineFieldMonitoringGrade>('monitoring-2')
  const [offlineStakeoutCsv, setOfflineStakeoutCsv] = useState(DEFAULT_OFFLINE_STAKEOUT_CSV)
  const [builtOfflinePacket, setBuiltOfflinePacket] = useState<BuiltOfflineFieldPacket | null>(null)
  const [offlineExportFeedback, setOfflineExportFeedback] = useState('')
  const [offlineIntakeText, setOfflineIntakeText] = useState('')
  const [offlineIntakeFileName, setOfflineIntakeFileName] = useState('')
  const [offlineStrictParentLink, setOfflineStrictParentLink] = useState(true)
  const [offlineIntakeCopyMsg, setOfflineIntakeCopyMsg] = useState('')

  // --- Deterministic Computations ---
  const iAngleResult = useMemo(() => {
    const a1 = Number(a1Mm)
    const b1 = Number(b1Mm)
    const a2 = Number(a2Mm)
    const b2 = Number(b2Mm)
    const dist = Number(iDistM)
    const prev = prevIArcsec.trim() ? Number(prevIArcsec) : undefined
    if (![a1, b1, a2, b2, dist].every(Number.isFinite) || dist <= 0) {
      return null
    }
    const dh1 = roundTo(a1 - b1, 3)
    const dh2 = roundTo(a2 - b2, 3)
    const rawI = ((dh1 - dh2) / (dist * 1000)) * ARCSEC_PER_RADIAN
    const iArcsec = roundTo(rawI, 2)
    const limit = levelGrade === 'grade-3' || levelGrade === 'grade-4' ? 20 : 15
    const iPassed = Math.abs(rawI) <= limit
    const drift = prev !== undefined && Number.isFinite(prev) ? roundTo(Math.abs(rawI - prev), 2) : undefined
    const driftPassed = drift === undefined ? true : drift < 3
    const passed = iPassed && driftPassed
    const status: 'PASS' | 'WARN' | 'FAIL' = !passed
      ? 'FAIL'
      : Math.abs(rawI) >= limit * 0.8 || (drift !== undefined && drift >= 2.4)
        ? 'WARN'
        : 'PASS'
    const recommendationZh = !iPassed
      ? `i 角 ${iArcsec.toFixed(2)}″ 超限（限差 ±${limit}″），请立即校准水准仪 i 角并复检！`
      : !driftPassed
        ? `单日漂移 ${drift!.toFixed(2)}″ ≥ 3″，请排查脚架与补偿器稳定性并复测！`
        : `i 角 ${iArcsec.toFixed(2)}″ 合格（限差 ±${limit}″${drift !== undefined ? `，漂移 ${drift.toFixed(2)}″ < 3″` : ''}），可正常观测。`
    return { dh1, dh2, iArcsec, limit, iPassed, drift, driftPassed, passed, status, recommendationZh }
  }, [a1Mm, b1Mm, a2Mm, b2Mm, iDistM, prevIArcsec, levelGrade])

  const tpsCalResult = useMemo(() => {
    const twoCLimit = tpsGrade === '0.5sec' ? 6 : tpsGrade === '1sec' ? 9 : 13
    const twoC = parseNumberList(rounds2cText)
    const vIdx = parseNumberList(vertIndexText)
    const prismRep = parseNumberList(prismRepeatText)
    const prismSwap = parseNumberList(prismInterchangeText)
    const twoCSpread = twoC.length >= 2 ? roundTo(Math.max(...twoC) - Math.min(...twoC), 2) : 0
    const vIdxSpread = vIdx.length >= 2 ? roundTo(Math.max(...vIdx) - Math.min(...vIdx), 2) : 0
    const edmM = Number(edmMeasuredM)
    const edmB = Number(edmBaselineM)
    const edmK = Number.isFinite(edmM) && Number.isFinite(edmB) ? roundTo((edmB - edmM) * 1000, 2) : undefined
    const repMm = prismRep.length >= 2 ? roundTo(Math.max(...prismRep) - Math.min(...prismRep), 3) : undefined
    const swapMm = prismSwap.length >= 2 ? roundTo(Math.max(...prismSwap) - Math.min(...prismSwap), 3) : undefined

    const rows = [
      { label: '一测回 2C 互差', value: `${twoCSpread.toFixed(2)}″`, limit: `≤ ${twoCLimit}″`, pass: twoCSpread <= twoCLimit },
      { label: '竖盘指标差互差', value: `${vIdxSpread.toFixed(2)}″`, limit: `≤ ${twoCLimit}″`, pass: vIdxSpread <= twoCLimit },
      ...(edmK !== undefined
        ? [{ label: '测距加常数 K', value: `${edmK.toFixed(2)} mm`, limit: '±2.0 mm', pass: Math.abs(edmK) <= 2.0 }]
        : []),
      ...(repMm !== undefined
        ? [{ label: '棱镜重复性', value: `${repMm.toFixed(2)} mm`, limit: '≤ 0.3 mm', pass: repMm <= 0.3 }]
        : []),
      ...(swapMm !== undefined
        ? [{ label: '棱镜互换性', value: `${swapMm.toFixed(2)} mm`, limit: '≤ 0.5 mm', pass: swapMm <= 0.5 }]
        : [])
    ]
    const allPass = rows.every((r) => r.pass)
    return { rows, allPass }
  }, [tpsGrade, rounds2cText, vertIndexText, edmMeasuredM, edmBaselineM, prismRepeatText, prismInterchangeText])

  const evaluatedCerts = useMemo(() => {
    const refMs = parseUtcDayMs(effectiveRefDate) ?? Date.now()
    return certs.map((cert) => {
      const validMs = parseUtcDayMs(cert.validUntilIso)
      const daysRemaining = validMs !== null ? Math.floor((validMs - refMs) / 86_400_000) : -999
      const status: 'valid' | 'expiring-soon' | 'urgent' | 'expired' =
        daysRemaining < 0
          ? 'expired'
          : daysRemaining <= 7
            ? 'urgent'
            : daysRemaining <= 30
              ? 'expiring-soon'
              : 'valid'
      return { cert, daysRemaining, status, blocking: status === 'expired' }
    })
  }, [certs, effectiveRefDate])

  const hasExpiredCert = evaluatedCerts.some((c) => c.blocking)

  const rapidQcResult = useMemo<RapidCheckOutput>(() => {
    if (rapidMode === 'raw') {
      return parseRawSingleStationBrowser(rawFieldText, rawFileName, tpsRapidGrade, levelGrade)
    }
    if (rapidMode === 'tps-structured') {
      const twoCLimit = tpsRapidGrade === '0.5sec' ? 6 : tpsRapidGrade === '1sec' ? 9 : 13
      const zeroLimit = tpsRapidGrade === '0.5sec' ? 4 : tpsRapidGrade === '1sec' ? 6 : 8
      const twoC = Math.abs(Number(tpsTwoCSpread) || 0)
      const vIdx = Math.abs(Number(tpsIndexSpread) || 0)
      const zero = Math.abs(Number(tpsZeroClosure) || 0)
      const checks: RapidCheckOutput['checks'] = [
        {
          labelZh: '2C 互差',
          measured: `${twoC.toFixed(1)}″`,
          limit: `${twoCLimit}″`,
          status: twoC > twoCLimit ? 'FAIL' : twoC >= twoCLimit * 0.8 ? 'WARN' : 'PASS'
        },
        {
          labelZh: '竖盘指标差互差',
          measured: `${vIdx.toFixed(1)}″`,
          limit: `${twoCLimit}″`,
          status: vIdx > twoCLimit ? 'FAIL' : vIdx >= twoCLimit * 0.8 ? 'WARN' : 'PASS'
        },
        {
          labelZh: '半测回归零差',
          measured: `${zero.toFixed(1)}″`,
          limit: `${zeroLimit}″`,
          status: zero > zeroLimit ? 'FAIL' : zero >= zeroLimit * 0.8 ? 'WARN' : 'PASS'
        }
      ]
      const failed = checks.filter((c) => c.status === 'FAIL')
      const verdict = failed.length > 0 ? 'REMEASURE' : checks.some((c) => c.status === 'WARN') ? 'WARN' : 'PASS'
      const roundLabel = tpsRoundNo.trim() ? `第 ${tpsRoundNo.trim()} 测回` : '当前测回'
      const instruction =
        twoC > twoCLimit
          ? `${tpsStationId} 2C 互差 ${twoC.toFixed(1)}″ 超限（限差 ${twoCLimit}″），请保持仪架不动，立即补测${roundLabel}！`
          : vIdx > twoCLimit
            ? `${tpsStationId} 竖盘指标差互差 ${vIdx.toFixed(1)}″ 超限（限差 ${twoCLimit}″），请复查整平后补测${roundLabel}！`
            : zero > zeroLimit
              ? `${tpsStationId} 半测回归零差 ${zero.toFixed(1)}″ 超限（限差 ${zeroLimit}″），请检查三脚架稳固性并重测${roundLabel}！`
              : `${tpsStationId} 全站仪各项限差全部合格，可迁站继续观测。`
      return {
        verdict,
        detectedFormat: '结构化全站仪单站快检',
        stationLabel: tpsStationId,
        checks,
        failedChecks: failed.map((f) => `${f.labelZh} ${f.measured} 超限（限差 ${f.limit}）`),
        operatorInstructionZh: instruction,
        ...(verdict === 'REMEASURE'
          ? {
              suggestedOrderItem: {
                stationId: tpsStationId,
                backsightIds: '',
                targetIds: '',
                reasonZh: `${roundLabel} ${failed[0]!.labelZh} ${failed[0]!.measured} 超限`,
                requiredTolerance: `${failed[0]!.labelZh} ≤ ${failed[0]!.limit}`,
                priority: 'P0-紧急' as WorkOrderPriority
              }
            }
          : {})
      }
    }

    const bsDist = Math.abs(Number(lvlBsDist) || 0)
    const fsDist = Math.abs(Number(lvlFsDist) || 0)
    const dh = lvlDhDiff.trim() ? Math.abs(Number(lvlDhDiff)) : undefined
    const limitImb = levelGrade === 'grade-1' ? 0.5 : levelGrade === 'grade-2' || levelGrade === 'monitoring-2' ? 1.0 : 2.0
    const limitSight = levelGrade === 'grade-1' ? 30 : levelGrade === 'grade-2' || levelGrade === 'monitoring-2' ? 50 : 75
    const limitDh = levelGrade === 'grade-1' ? 0.3 : levelGrade === 'grade-2' || levelGrade === 'monitoring-2' ? 0.5 : 1.5
    return buildLevelingRapidOutput(
      '结构化水准单站快检',
      `${lvlBsId}→${lvlFsId}`,
      lvlBsId,
      lvlFsId,
      Math.max(bsDist, fsDist),
      Math.abs(bsDist - fsDist),
      dh !== undefined && Number.isFinite(dh) ? dh : undefined,
      limitSight,
      limitImb,
      limitDh
    )
  }, [
    rapidMode,
    rawFieldText,
    rawFileName,
    tpsRapidGrade,
    levelGrade,
    tpsStationId,
    tpsRoundNo,
    tpsTwoCSpread,
    tpsIndexSpread,
    tpsZeroClosure,
    lvlBsId,
    lvlFsId,
    lvlBsDist,
    lvlFsDist,
    lvlDhDiff
  ])

  const initialValueResult = useMemo(() => {
    const vals = parseNumberList(initReadingsText)
    const limit = Number(initMaxRangeMm) > 0 ? Number(initMaxRangeMm) : 1.0
    if (vals.length === 0) return null
    const min = Math.min(...vals)
    const max = Math.max(...vals)
    const range = roundTo(max - min, 3)
    const mean = roundTo(vals.reduce((a, b) => a + b, 0) / vals.length, 3)
    const sorted = [...vals].sort((a, b) => a - b)
    const mid = Math.floor(sorted.length / 2)
    const median = sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
    const outlierIndices =
      range > limit
        ? vals.map((v, idx) => (Math.abs(v - median) > limit / 2 ? idx : -1)).filter((i) => i >= 0)
        : []
    const passed = vals.length >= 3 && range <= limit
    return { vals, min, max, range, mean, limit, outlierIndices, passed }
  }, [initReadingsText, initMaxRangeMm])

  const burialChecklistPassed = burialStable && burialPhoto && burialSketch && burialCap && Boolean(initialValueResult?.passed)

  const aliasResult = useMemo(() => {
    const prev = Number(lastCumMm)
    const init = Number(newInitMm)
    const curr = Number(newCurrMm)
    if (![prev, init, curr].every(Number.isFinite)) return null
    const delta = roundTo(curr - init, 3)
    const continuous = roundTo(prev + delta, 3)
    return {
      aliasChain: `${origPointId.trim() || '原测点'} -> ${replPointId.trim() || '替代点'}`,
      delta,
      continuous,
      formula: `${prev.toFixed(3)} + (${curr.toFixed(3)} - ${init.toFixed(3)}) = ${continuous.toFixed(3)} mm`
    }
  }, [origPointId, replPointId, lastCumMm, newInitMm, newCurrMm])

  const workOrderPreview = useMemo(() => {
    const workOrderId = `RWO-${effectiveRefDate.replace(/-/g, '')}-${String(orderItems.length).padStart(2, '0')}`
    const highestPriority: WorkOrderPriority = orderItems.some((i) => i.priority === 'P0-紧急')
      ? 'P0-紧急'
      : orderItems.some((i) => i.priority === 'P1-高')
        ? 'P1-高'
        : 'P2-常规'
    const stations = orderItems.map((i) => i.stationId).filter(Boolean)
    const rows = orderItems.map(
      (item, idx) =>
        `| ${idx + 1} | ${item.stationId} | ${item.backsightIds || '—'} | ${item.targetIds || '—'} | ${item.requiredTolerance} | ${item.reasonZh} |`
    )
    const markdownText = [
      `# 外业复测任务单（${workOrderId}）`,
      '',
      `- **项目名称**：${orderProjectName || projectName}`,
      `- **优先级**：${highestPriority}`,
      `- **签发日期**：${effectiveRefDate}`,
      `- **涉及测站**：${stations.join('、') || '—'}`,
      '',
      '## 一、待复测清单与限差要求',
      '',
      '| 序号 | 测站/测段 | 后视点 | 目标点 | 复测限差要求 | 复测原因 |',
      '| --- | --- | --- | --- | --- | --- |',
      ...rows,
      '',
      '## 二、外业安全与质控检查清单',
      '',
      ...DEFAULT_SAFETY_CHECKLIST.map((line) => `- [ ] ${line}`),
      '',
      '> 注：本任务单由 RailWise AI 确定性引擎生成，正式下发前须经项目测量工程师复核确认。'
    ].join('\n')

    const imCardSummary = [
      `【外业复测任务单 ${workOrderId}｜${highestPriority}】`,
      `项目：${orderProjectName || projectName}`,
      `测站：${stations.join('、') || '待补充'}`,
      `原因：${orderItems.map((i) => `${i.stationId}:${i.reasonZh}`).join('；')}`,
      '请现场复测完成后立即回传原始手簿，执行快检闭环销项！'
    ].join('\n')

    return { workOrderId, highestPriority, markdownText, imCardSummary }
  }, [effectiveRefDate, orderItems, orderProjectName, projectName])

  const copyText = async (text: string, onDone: (msg: string) => void): Promise<void> => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
      }
      onDone('已复制到剪贴板')
    } catch {
      onDone('复制失败，请手动选中复制')
    }
  }

  const handleRawFileDrop = async (event: ReactDragEvent<HTMLDivElement>): Promise<void> => {
    event.preventDefault()
    const file = event.dataTransfer?.files?.[0]
    if (!file) return
    const content = await file.text()
    setRawFileName(file.name)
    setRawFieldText(content)
    setRapidMode('raw')
  }

  const handleAddCert = (): void => {
    if (!newCertId.trim() || !newCertName.trim() || !newCertValidUntil.trim()) return
    setCerts((prev) => [
      ...prev,
      {
        id: `cert-${Date.now()}`,
        instrumentId: newCertId.trim(),
        instrumentName: newCertName.trim(),
        model: '',
        certificateNo: '待登记',
        validUntilIso: newCertValidUntil.trim()
      }
    ])
    setNewCertId('')
    setNewCertName('')
  }

  const handleAddOrderItem = (): void => {
    if (!draftStationId.trim() || !draftReason.trim()) return
    setOrderItems((prev) => [
      ...prev,
      {
        id: `item-${Date.now()}`,
        stationId: draftStationId.trim(),
        backsightIds: draftBacksights.trim(),
        targetIds: draftTargets.trim(),
        reasonZh: draftReason.trim(),
        requiredTolerance: draftTolerance.trim() || '按对应规范限差执行',
        priority: draftPriority
      }
    ])
    setDraftStationId('')
    setDraftBacksights('')
    setDraftTargets('')
    setDraftReason('')
  }

  const handlePromoteRapidToOrder = (): void => {
    const item = rapidQcResult.suggestedOrderItem
    if (!item) return
    setOrderItems((prev) => [...prev, { ...item, id: `item-${Date.now()}` }])
    setActiveTab('work-order')
    setOrderActionFeedback('已将单站超限项加入复测任务单')
  }

  const handlePushOrder = async (): Promise<void> => {
    if (orderItems.length === 0 || pushingOrder) return
    setPushingOrder(true)
    setOrderActionFeedback('')
    try {
      if (onPushWorkOrder) {
        const res = await onPushWorkOrder({
          workOrderId: workOrderPreview.workOrderId,
          markdownText: workOrderPreview.markdownText,
          imCardSummary: workOrderPreview.imCardSummary
        })
        setOrderActionFeedback(res && res.ok === false ? res.message || '推送失败' : '已推送至已绑定外业移动群')
      } else {
        await copyText(workOrderPreview.imCardSummary, () => undefined)
        setOrderActionFeedback('未绑定自动推送回调，已自动复制群发摘要，可直接粘贴至钉钉/飞书/微信群')
      }
    } catch (error) {
      setOrderActionFeedback(error instanceof Error ? error.message : '推送失败')
    } finally {
      setPushingOrder(false)
    }
  }

  const parsedOfflineStakeoutPoints = useMemo(
    () => parseStakeoutPointsCsv(offlineStakeoutCsv),
    [offlineStakeoutCsv]
  )

  const offlineIntakeReport = useMemo(() => {
    if (!offlineIntakeText.trim()) return null
    const expectedSha =
      offlineStrictParentLink && builtOfflinePacket ? builtOfflinePacket.manifestSha256 : undefined
    return verifyAndIngestOfflineReturnPacket(offlineIntakeText, expectedSha)
  }, [offlineIntakeText, offlineStrictParentLink, builtOfflinePacket])

  const triggerTextDownload = (content: string, filename: string, mimeType: string, label: string): void => {
    try {
      if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        const blob = new Blob([content], { type: mimeType })
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = filename
        document.body.appendChild(a)
        a.click()
        a.remove()
        URL.revokeObjectURL(url)
      }
      setOfflineExportFeedback(`已导出 ${label}：${filename}`)
    } catch {
      setOfflineExportFeedback(`当前环境受限，请使用“复制清单 JSON”保存 ${filename}`)
    }
  }

  const handleBuildOfflinePacket = (): void => {
    const resolvedProject = orderProjectName.trim() || projectName
    const resolvedShift = offlineShiftName.trim() || `${effectiveRefDate} 夜班天窗点 #1`
    const built = buildOfflineFieldPacket({
      projectName: resolvedProject,
      shiftName: resolvedShift,
      ...(offlineTunnelSection.trim() ? { tunnelSection: offlineTunnelSection.trim() } : {}),
      ...(offlineOperatorName.trim() ? { operatorName: offlineOperatorName.trim() } : {}),
      lineType: offlineLineType,
      monitoringGrade: offlineMonitoringGrade,
      stakeoutPoints: parsedOfflineStakeoutPoints,
      generatedAtIso: `${effectiveRefDate}T14:00:00.000Z`
    })
    setBuiltOfflinePacket(built)
    setOfflineExportFeedback(
      `已生成零信号离线隧道作业包（${built.packetJson.packetId}），含 ${built.packetJson.checklistItems.length} 项安全核查与 ${built.packetJson.stakeoutPoints.length} 个放样点。`
    )
  }

  const handleOfflineReturnDrop = async (event: ReactDragEvent<HTMLDivElement>): Promise<void> => {
    event.preventDefault()
    const file = event.dataTransfer?.files?.[0]
    if (!file) return
    const text = await file.text()
    setOfflineIntakeFileName(file.name)
    setOfflineIntakeText(text)
  }

  const handleLoadSampleOfflineReturn = (): void => {
    const basePacket =
      builtOfflinePacket ??
      buildOfflineFieldPacket({
        projectName: orderProjectName.trim() || projectName,
        shiftName: offlineShiftName.trim() || `${effectiveRefDate} 夜班天窗点 #1`,
        ...(offlineTunnelSection.trim() ? { tunnelSection: offlineTunnelSection.trim() } : {}),
        ...(offlineOperatorName.trim() ? { operatorName: offlineOperatorName.trim() } : {}),
        lineType: offlineLineType,
        monitoringGrade: offlineMonitoringGrade,
        stakeoutPoints: parsedOfflineStakeoutPoints,
        generatedAtIso: `${effectiveRefDate}T14:00:00.000Z`
      })
    if (!builtOfflinePacket) {
      setBuiltOfflinePacket(basePacket)
    }
    const signedSample = signOfflineFieldReturnPacket({
      schemaVersion: OFFLINE_FIELD_PACKET_SCHEMA_VERSION,
      packetKind: OFFLINE_FIELD_RETURN_KIND,
      parentPacketId: basePacket.packetJson.packetId,
      parentPacketSha256: basePacket.manifestSha256,
      projectName: basePacket.packetJson.projectName,
      shiftName: basePacket.packetJson.shiftName,
      ...(basePacket.packetJson.tunnelSection ? { tunnelSection: basePacket.packetJson.tunnelSection } : {}),
      operatorName: offlineOperatorName.trim() || '张工',
      lineType: basePacket.packetJson.lineType,
      monitoringGrade: basePacket.packetJson.monitoringGrade,
      exportedAtIso: `${effectiveRefDate}T19:30:00.000Z`,
      meteorology: {
        temperatureC: 18.5,
        pressureHpa: 1012.3,
        humidityPct: 76,
        tunnelVentilation: '机械通风良好'
      },
      iAngleRecords: [
        {
          instrumentId: 'LVL-01',
          a1Mm: 1520.4,
          b1Mm: 1310.2,
          a2Mm: 1605.0,
          b2Mm: 1396.0,
          distanceM: 50,
          grade: basePacket.packetJson.monitoringGrade,
          previousIAngleArcsec: 3.5,
          reportedIAngleArcsec: 4.95,
          reportedPassed: true
        }
      ],
      checklistResponses: basePacket.packetJson.checklistItems.map((item) => ({
        id: item.id,
        title: item.title,
        mandatory: item.mandatory,
        checked: true,
        checkedAtIso: `${effectiveRefDate}T15:05:00.000Z`
      })),
      burialInspections: [
        {
          pointId: basePacket.packetJson.stakeoutPoints[0]?.pointId || 'ZDC-01',
          status: 'intact',
          stable: true,
          protectionCapOk: true,
          sketchCompleted: true,
          photoDataUrl: SAMPLE_RETURN_PHOTO_DATA_URL,
          photoCaption: '洞内测点强制标志验收近景'
        }
      ],
      stakeoutCompletedIds: basePacket.packetJson.stakeoutPoints.map((pt) => pt.pointId),
      fieldNotes: '天窗点作业按计划完成，原始手簿已核对封存。'
    })
    setOfflineIntakeFileName(`railwise-return-${basePacket.packetJson.packetId}.json`)
    setOfflineIntakeText(JSON.stringify(signedSample, null, 2))
  }

  const tabs: ReadonlyArray<{ id: SurveyFieldGuidanceTabId; label: string; icon: ReactElement }> = [
    { id: 'calibration', label: '仪器检校与证书', icon: <Wrench className="h-3.5 w-3.5" aria-hidden="true" /> },
    { id: 'rapid-qc', label: '单站外业快检', icon: <Compass className="h-3.5 w-3.5" aria-hidden="true" /> },
    { id: 'burial-alias', label: '埋设验收与换点', icon: <Layers className="h-3.5 w-3.5" aria-hidden="true" /> },
    { id: 'work-order', label: '复测任务单', icon: <ClipboardCheck className="h-3.5 w-3.5" aria-hidden="true" /> },
    { id: 'offline-packet', label: '离线隧道包', icon: <WifiOff className="h-3.5 w-3.5" aria-hidden="true" /> }
  ]

  const inputClass =
    'mt-1 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 py-1.5 text-[12px] text-ds-ink focus:border-accent focus:outline-none'

  return (
    <section
      aria-label="外业测绘指导工作台"
      data-testid="survey-field-guidance-panel"
      className="flex min-w-0 flex-col gap-4 rounded-xl border border-ds-border bg-ds-card p-4 text-[12px] text-ds-ink"
    >
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-ds-border-muted pb-3">
        <div>
          <h3 className="text-[14px] font-semibold text-ds-ink">外业测绘指导与单站快检</h3>
          <p className="mt-0.5 text-[11.5px] text-ds-muted">
            覆盖仪器检校与证书台账、单站手簿实时快检、埋设初值验收与换点连续性及《外业复测任务单》闭环。
          </p>
        </div>
        {hasExpiredCert ? (
          <div
            role="alert"
            className="inline-flex items-center gap-1.5 rounded-lg border border-red-300 bg-red-50 px-2.5 py-1 text-[11.5px] font-medium text-red-700 dark:border-red-500/40 dark:bg-red-500/15 dark:text-red-200"
          >
            <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>存在检定证书已过期仪器，严禁用于外业！</span>
          </div>
        ) : null}
      </header>

      {/* Sub-tabs */}
      <div
        role="tablist"
        aria-label="外业测绘指导功能切换"
        className="grid grid-cols-2 gap-1.5 rounded-xl border border-ds-border-muted bg-ds-subtle p-1 sm:grid-cols-5"
      >
        {tabs.map((tab) => {
          const active = activeTab === tab.id
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`field-tab-${tab.id}`}
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] font-medium transition ${
                active
                  ? 'bg-ds-card text-accent shadow-sm ring-1 ring-ds-border'
                  : 'text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
              }`}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          )
        })}
      </div>

      {/* Tab 1: Calibration & Certificates */}
      {activeTab === 'calibration' ? (
        <div className="grid gap-4" data-testid="field-panel-calibration">
          {/* Leveling i-angle */}
          <div className="rounded-xl border border-ds-border-muted bg-ds-subtle p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-[13px] font-semibold text-ds-ink">水准仪 i 角检验（Frey / A-B-B-A 站法）</h4>
              <div className="w-56">
                <AccessibleSelect<LevelGradeOption>
                  ariaLabel="水准测量等级"
                  testId="field-level-grade-select"
                  value={levelGrade}
                  options={LEVEL_GRADE_OPTIONS}
                  onChange={setLevelGrade}
                />
              </div>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
              <label className="text-[11.5px] text-ds-muted">
                中点后视 a1 (mm)
                <input aria-label="a1Mm" value={a1Mm} onChange={(e) => setA1Mm(e.target.value)} className={inputClass} />
              </label>
              <label className="text-[11.5px] text-ds-muted">
                中点前视 b1 (mm)
                <input aria-label="b1Mm" value={b1Mm} onChange={(e) => setB1Mm(e.target.value)} className={inputClass} />
              </label>
              <label className="text-[11.5px] text-ds-muted">
                偏站后视 a2 (mm)
                <input aria-label="a2Mm" value={a2Mm} onChange={(e) => setA2Mm(e.target.value)} className={inputClass} />
              </label>
              <label className="text-[11.5px] text-ds-muted">
                偏站前视 b2 (mm)
                <input aria-label="b2Mm" value={b2Mm} onChange={(e) => setB2Mm(e.target.value)} className={inputClass} />
              </label>
              <label className="text-[11.5px] text-ds-muted">
                尺间距 D (m)
                <input aria-label="distanceM" value={iDistM} onChange={(e) => setIDistM(e.target.value)} className={inputClass} />
              </label>
              <label className="text-[11.5px] text-ds-muted">
                前日 i 角 (″)
                <input aria-label="previousIAngleArcsec" value={prevIArcsec} onChange={(e) => setPrevIArcsec(e.target.value)} className={inputClass} />
              </label>
            </div>
            {iAngleResult ? (
              <div
                data-testid="field-i-angle-result"
                className={`mt-3 rounded-lg border px-3 py-2.5 ${
                  iAngleResult.status === 'FAIL'
                    ? 'border-red-300 bg-red-50 text-red-800 dark:border-red-500/40 dark:bg-red-500/15 dark:text-red-200'
                    : iAngleResult.status === 'WARN'
                      ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-100'
                      : 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-100'
                }`}
              >
                <div className="flex flex-wrap items-center gap-x-5 gap-y-1 font-medium tabular-nums">
                  <span>Δh1 = {iAngleResult.dh1.toFixed(2)} mm</span>
                  <span>Δh2 = {iAngleResult.dh2.toFixed(2)} mm</span>
                  <span>i 角 = {iAngleResult.iArcsec.toFixed(2)}″（限差 ±{iAngleResult.limit}″）</span>
                  {iAngleResult.drift !== undefined ? (
                    <span>日漂移 = {iAngleResult.drift.toFixed(2)}″（限差 &lt; 3″）</span>
                  ) : null}
                  <span className="font-semibold">
                    {iAngleResult.passed ? '判定：合格' : '判定：超限停用'}
                  </span>
                </div>
                <p className="mt-1 text-[11.5px] opacity-90">{iAngleResult.recommendationZh}</p>
              </div>
            ) : null}
          </div>

          {/* Total Station 2C / EDM / Prism */}
          <div className="rounded-xl border border-ds-border-muted bg-ds-subtle p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-[13px] font-semibold text-ds-ink">全站仪 2C / 竖盘指标差 / 测距加常数与棱镜检校</h4>
              <div className="w-56">
                <AccessibleSelect<TpsGradeOption>
                  ariaLabel="全站仪精度等级"
                  testId="field-tps-grade-select"
                  value={tpsGrade}
                  options={TPS_GRADE_OPTIONS}
                  onChange={setTpsGrade}
                />
              </div>
            </div>
            <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              <label className="text-[11.5px] text-ds-muted">
                各方向 2C 值 (″，逗号分隔)
                <input value={rounds2cText} onChange={(e) => setRounds2cText(e.target.value)} className={inputClass} />
              </label>
              <label className="text-[11.5px] text-ds-muted">
                竖盘指标差 (″，逗号分隔)
                <input value={vertIndexText} onChange={(e) => setVertIndexText(e.target.value)} className={inputClass} />
              </label>
              <label className="text-[11.5px] text-ds-muted">
                基线实测距 / 标准基线长 (m)
                <div className="mt-1 grid grid-cols-2 gap-1.5">
                  <input aria-label="edmMeasuredM" value={edmMeasuredM} onChange={(e) => setEdmMeasuredM(e.target.value)} className="w-full rounded-lg border border-ds-border bg-ds-card px-2 py-1.5 text-[12px] text-ds-ink" />
                  <input aria-label="edmBaselineM" value={edmBaselineM} onChange={(e) => setEdmBaselineM(e.target.value)} className="w-full rounded-lg border border-ds-border bg-ds-card px-2 py-1.5 text-[12px] text-ds-ink" />
                </div>
              </label>
              <label className="text-[11.5px] text-ds-muted">
                棱镜重复性读数 (mm，限差 ≤ 0.3)
                <input value={prismRepeatText} onChange={(e) => setPrismRepeatText(e.target.value)} className={inputClass} />
              </label>
              <label className="text-[11.5px] text-ds-muted sm:col-span-2">
                棱镜互换性读数 (mm，限差 ≤ 0.5)
                <input value={prismInterchangeText} onChange={(e) => setPrismInterchangeText(e.target.value)} className={inputClass} />
              </label>
            </div>
            <div className="mt-3 overflow-auto rounded-lg border border-ds-border-muted bg-ds-card">
              <table className="w-full text-left text-[11.5px]">
                <thead className="bg-ds-subtle text-ds-muted">
                  <tr>
                    <th className="px-3 py-1.5">检校项目</th>
                    <th className="px-3 py-1.5">实测值</th>
                    <th className="px-3 py-1.5">规范限差</th>
                    <th className="px-3 py-1.5">结论</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ds-border-muted">
                  {tpsCalResult.rows.map((row) => (
                    <tr key={row.label}>
                      <td className="px-3 py-1.5 font-medium text-ds-ink">{row.label}</td>
                      <td className="px-3 py-1.5 tabular-nums text-ds-ink">{row.value}</td>
                      <td className="px-3 py-1.5 tabular-nums text-ds-muted">{row.limit}</td>
                      <td className="px-3 py-1.5">
                        <span className={row.pass ? 'font-medium text-emerald-700 dark:text-emerald-300' : 'font-semibold text-red-700 dark:text-red-300'}>
                          {row.pass ? '合格' : '超限'}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Certificate Expiry Ledger */}
          <div className="rounded-xl border border-ds-border-muted bg-ds-subtle p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-[13px] font-semibold text-ds-ink">仪器计量检定证书到期台账（核查基准日：{effectiveRefDate}）</h4>
              <span className="text-[11.5px] text-ds-muted">
                ≤30天预警 · ≤7天紧急 · 过期阻断
              </span>
            </div>
            <div className="mt-3 overflow-auto rounded-lg border border-ds-border-muted bg-ds-card">
              <table className="w-full text-left text-[11.5px]">
                <thead className="bg-ds-subtle text-ds-muted">
                  <tr>
                    <th className="px-3 py-1.5">编号</th>
                    <th className="px-3 py-1.5">仪器名称</th>
                    <th className="px-3 py-1.5">有效期至</th>
                    <th className="px-3 py-1.5">剩余天数</th>
                    <th className="px-3 py-1.5">状态</th>
                    <th className="px-3 py-1.5">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ds-border-muted">
                  {evaluatedCerts.map(({ cert, daysRemaining, status }) => (
                    <tr key={cert.id}>
                      <td className="px-3 py-1.5 font-mono text-ds-ink">{cert.instrumentId}</td>
                      <td className="px-3 py-1.5 text-ds-ink">{cert.instrumentName}</td>
                      <td className="px-3 py-1.5 tabular-nums text-ds-muted">{cert.validUntilIso}</td>
                      <td className="px-3 py-1.5 tabular-nums text-ds-ink">{daysRemaining} 天</td>
                      <td className="px-3 py-1.5">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                            status === 'expired'
                              ? 'bg-red-500/15 text-red-700 dark:text-red-300'
                              : status === 'urgent'
                                ? 'bg-amber-500/15 text-amber-800 dark:text-amber-200'
                                : status === 'expiring-soon'
                                  ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                                  : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          }`}
                        >
                          {status === 'expired' ? '已过期（阻断）' : status === 'urgent' ? '紧急到期' : status === 'expiring-soon' ? '即将到期' : '有效'}
                        </span>
                      </td>
                      <td className="px-3 py-1.5">
                        <button
                          type="button"
                          aria-label={`删除证书 ${cert.instrumentId}`}
                          onClick={() => setCerts((prev) => prev.filter((c) => c.id !== cert.id))}
                          className="inline-flex h-6 w-6 items-center justify-center rounded text-ds-muted hover:bg-ds-hover hover:text-red-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-4">
              <input placeholder="仪器编号（如 LVL-02）" value={newCertId} onChange={(e) => setNewCertId(e.target.value)} className={inputClass} />
              <input placeholder="仪器名称（如 Trimble DiNi03）" value={newCertName} onChange={(e) => setNewCertName(e.target.value)} className={inputClass} />
              <input aria-label="新证书有效期" type="date" value={newCertValidUntil} onChange={(e) => setNewCertValidUntil(e.target.value)} className={inputClass} />
              <button
                type="button"
                onClick={handleAddCert}
                className="mt-1 inline-flex h-[32px] items-center justify-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-3 text-[12px] font-medium text-ds-ink hover:bg-ds-hover"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                登记证书
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Tab 2: Rapid Single-Station QC */}
      {activeTab === 'rapid-qc' ? (
        <div className="grid gap-4" data-testid="field-panel-rapid-qc">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-ds-border-muted bg-ds-subtle p-3">
            <div className="w-72">
              <AccessibleSelect<RapidMode>
                ariaLabel="快检输入模式"
                testId="field-rapid-mode-select"
                value={rapidMode}
                options={RAPID_MODE_OPTIONS}
                onChange={setRapidMode}
              />
            </div>
            <div className="w-56">
              {rapidMode === 'leveling-structured' ? (
                <AccessibleSelect<LevelGradeOption>
                  ariaLabel="水准快检等级"
                  testId="field-rapid-level-grade-select"
                  value={levelGrade}
                  options={LEVEL_GRADE_OPTIONS}
                  onChange={setLevelGrade}
                />
              ) : (
                <AccessibleSelect<TpsGradeOption>
                  ariaLabel="全站仪快检等级"
                  testId="field-rapid-tps-grade-select"
                  value={tpsRapidGrade}
                  options={TPS_GRADE_OPTIONS}
                  onChange={setTpsRapidGrade}
                />
              )}
            </div>
          </div>

          {rapidMode === 'raw' ? (
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => void handleRawFileDrop(e)}
              className="rounded-xl border border-dashed border-ds-border bg-ds-subtle p-3.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[12px] font-medium text-ds-ink">
                  <Upload className="h-4 w-4 text-accent" aria-hidden="true" />
                  <span>拖入或粘贴单站 .gsi / .m5 / .dat / .suc 原文</span>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    aria-label="手簿文件名"
                    value={rawFileName}
                    onChange={(e) => setRawFileName(e.target.value)}
                    className="w-40 rounded-lg border border-ds-border bg-ds-card px-2 py-1 text-[11.5px] text-ds-ink"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setRawFileName('dna03-sample.gsi')
                      setRawFieldText(
                        [
                          '110001+0000BM01 331..8+00150000 32...0+00025000',
                          '110002+00000P01 332..8+00120000 32...0+00028500',
                          '110003+00000P01 336..8+00120004 32...0+00028500',
                          '110004+0000BM01 335..8+00150002 32...0+00025000'
                        ].join('\n')
                      )
                    }}
                    className="rounded-lg border border-ds-border bg-ds-card px-2.5 py-1 text-[11.5px] text-ds-muted hover:bg-ds-hover hover:text-ds-ink"
                  >
                    载入示例 GSI
                  </button>
                </div>
              </div>
              <textarea
                aria-label="单站手簿原文"
                rows={5}
                value={rawFieldText}
                onChange={(e) => setRawFieldText(e.target.value)}
                placeholder="在此粘贴 Leica .gsi / Trimble .m5 / .dat / .suc 单站原始观测片段..."
                className="mt-2.5 w-full rounded-lg border border-ds-border bg-ds-card p-2.5 font-mono text-[11.5px] text-ds-ink focus:border-accent focus:outline-none"
              />
            </div>
          ) : rapidMode === 'tps-structured' ? (
            <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-ds-border-muted bg-ds-subtle p-3.5 sm:grid-cols-5">
              <label className="text-[11.5px] text-ds-muted">
                测站名称
                <input aria-label="测站名称" value={tpsStationId} onChange={(e) => setTpsStationId(e.target.value)} className={inputClass} />
              </label>
              <label className="text-[11.5px] text-ds-muted">
                测回号
                <input aria-label="测回号" value={tpsRoundNo} onChange={(e) => setTpsRoundNo(e.target.value)} className={inputClass} />
              </label>
              <label className="text-[11.5px] text-ds-muted">
                2C 互差 (″)
                <input aria-label="2C互差" value={tpsTwoCSpread} onChange={(e) => setTpsTwoCSpread(e.target.value)} className={inputClass} />
              </label>
              <label className="text-[11.5px] text-ds-muted">
                竖盘指标差互差 (″)
                <input aria-label="指标差互差" value={tpsIndexSpread} onChange={(e) => setTpsIndexSpread(e.target.value)} className={inputClass} />
              </label>
              <label className="text-[11.5px] text-ds-muted">
                半测回归零差 (″)
                <input aria-label="半测回归零差" value={tpsZeroClosure} onChange={(e) => setTpsZeroClosure(e.target.value)} className={inputClass} />
              </label>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-ds-border-muted bg-ds-subtle p-3.5 sm:grid-cols-5">
              <label className="text-[11.5px] text-ds-muted">
                后视点
                <input aria-label="后视点" value={lvlBsId} onChange={(e) => setLvlBsId(e.target.value)} className={inputClass} />
              </label>
              <label className="text-[11.5px] text-ds-muted">
                前视点
                <input aria-label="前视点" value={lvlFsId} onChange={(e) => setLvlFsId(e.target.value)} className={inputClass} />
              </label>
              <label className="text-[11.5px] text-ds-muted">
                后视距 (m)
                <input aria-label="后视距" value={lvlBsDist} onChange={(e) => setLvlBsDist(e.target.value)} className={inputClass} />
              </label>
              <label className="text-[11.5px] text-ds-muted">
                前视距 (m)
                <input aria-label="前视距" value={lvlFsDist} onChange={(e) => setLvlFsDist(e.target.value)} className={inputClass} />
              </label>
              <label className="text-[11.5px] text-ds-muted">
                两次高差之差 (mm)
                <input aria-label="两次高差之差" value={lvlDhDiff} onChange={(e) => setLvlDhDiff(e.target.value)} className={inputClass} />
              </label>
            </div>
          )}

          {/* Traffic-light verdict & operator instruction */}
          <div
            data-testid="field-rapid-verdict"
            className={`rounded-xl border p-3.5 ${
              rapidQcResult.verdict === 'REMEASURE'
                ? 'border-red-300 bg-red-50 text-red-900 dark:border-red-500/40 dark:bg-red-500/15 dark:text-red-100'
                : rapidQcResult.verdict === 'WARN'
                  ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-100'
                  : 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-100'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-semibold">
                {rapidQcResult.verdict === 'REMEASURE' ? (
                  <XCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                ) : rapidQcResult.verdict === 'WARN' ? (
                  <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                )}
                <span>
                  快检结论：{rapidQcResult.verdict} · {rapidQcResult.detectedFormat}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void copyText(rapidQcResult.operatorInstructionZh, setRapidCopyMessage)}
                  className="inline-flex items-center gap-1 rounded-lg border border-current/25 bg-ds-card px-2.5 py-1 text-[11.5px] font-medium text-ds-ink hover:bg-ds-hover"
                >
                  <ClipboardCopy className="h-3.5 w-3.5" aria-hidden="true" />
                  复制现场指令
                </button>
                {rapidQcResult.suggestedOrderItem ? (
                  <button
                    type="button"
                    data-testid="field-promote-to-order"
                    onClick={handlePromoteRapidToOrder}
                    className="inline-flex items-center gap-1 rounded-lg bg-accent px-2.5 py-1 text-[11.5px] font-semibold text-white hover:brightness-105"
                  >
                    <FileWarning className="h-3.5 w-3.5" aria-hidden="true" />
                    生成复测任务单
                  </button>
                ) : null}
              </div>
            </div>
            <p className="mt-2 rounded-lg bg-ds-card/80 px-3 py-2 text-[12.5px] font-medium text-ds-ink">
              {rapidQcResult.operatorInstructionZh}
            </p>
            {rapidCopyMessage ? <p className="mt-1 text-[11px]">{rapidCopyMessage}</p> : null}
            {rapidQcResult.checks.length > 0 ? (
              <div className="mt-2.5 grid grid-cols-1 gap-1.5 sm:grid-cols-3">
                {rapidQcResult.checks.map((c) => (
                  <div key={c.labelZh} className="rounded-lg border border-ds-border-muted bg-ds-card px-2.5 py-1.5 text-[11.5px] text-ds-ink">
                    <div className="text-ds-muted">{c.labelZh}</div>
                    <div className="mt-0.5 flex items-center justify-between font-medium tabular-nums">
                      <span>{c.measured} / 限差 {c.limit}</span>
                      <span className={c.status === 'FAIL' ? 'text-red-600 dark:text-red-300' : c.status === 'WARN' ? 'text-amber-700 dark:text-amber-300' : 'text-emerald-700 dark:text-emerald-300'}>
                        {c.status}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Tab 3: Burial Acceptance & Point Replacement Alias */}
      {activeTab === 'burial-alias' ? (
        <div className="grid gap-4 lg:grid-cols-2" data-testid="field-panel-burial-alias">
          <div className="rounded-xl border border-ds-border-muted bg-ds-subtle p-3.5">
            <h4 className="text-[13px] font-semibold text-ds-ink">初值 3 测回重复性检验与埋设验收</h4>
            <div className="mt-3 grid grid-cols-2 gap-2.5">
              <label className="text-[11.5px] text-ds-muted">
                测点编号
                <input aria-label="初值测点编号" value={initPointId} onChange={(e) => setInitPointId(e.target.value)} className={inputClass} />
              </label>
              <label className="text-[11.5px] text-ds-muted">
                极差限差 (mm)
                <input aria-label="极差限差" value={initMaxRangeMm} onChange={(e) => setInitMaxRangeMm(e.target.value)} className={inputClass} />
              </label>
              <label className="col-span-2 text-[11.5px] text-ds-muted">
                独立初值观测读数 (mm，至少 3 次，逗号分隔)
                <input aria-label="初值观测读数" value={initReadingsText} onChange={(e) => setInitReadingsText(e.target.value)} className={inputClass} />
              </label>
            </div>
            {initialValueResult ? (
              <div
                data-testid="field-initial-value-result"
                className={`mt-3 rounded-lg border px-3 py-2 text-[11.5px] ${
                  initialValueResult.passed
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-100'
                    : 'border-red-300 bg-red-50 text-red-900 dark:border-red-500/40 dark:bg-red-500/15 dark:text-red-100'
                }`}
              >
                <div className="flex flex-wrap gap-x-4 gap-y-1 font-medium tabular-nums">
                  <span>测回数：{initialValueResult.vals.length}</span>
                  <span>极差：{initialValueResult.range.toFixed(2)} mm（限差 {initialValueResult.limit.toFixed(1)} mm）</span>
                  <span>初值均值：{initialValueResult.mean.toFixed(3)} mm</span>
                </div>
                {initialValueResult.outlierIndices.length > 0 ? (
                  <p className="mt-1">
                    疑似异常测回：{initialValueResult.outlierIndices.map((i) => `第 ${i + 1} 次`).join('、')}，请剔除后补测！
                  </p>
                ) : null}
              </div>
            ) : null}

            <div className="mt-3 space-y-1.5 border-t border-ds-border-muted pt-3 text-[12px]">
              <div className="font-medium text-ds-ink">埋设验收核查项</div>
              <label className="flex items-center gap-2 text-ds-muted">
                <input type="checkbox" checked={burialStable} onChange={(e) => setBurialStable(e.target.checked)} />
                测点埋设稳固、无松动且避开施工扰动盲区
              </label>
              <label className="flex items-center gap-2 text-ds-muted">
                <input type="checkbox" checked={burialPhoto} onChange={(e) => setBurialPhoto(e.target.checked)} />
                已留存点位远近景验收照片及点号喷涂标识
              </label>
              <label className="flex items-center gap-2 text-ds-muted">
                <input type="checkbox" checked={burialSketch} onChange={(e) => setBurialSketch(e.target.checked)} />
                已绘制点之记示意图并登记里程/高程位置
              </label>
              <label className="flex items-center gap-2 text-ds-muted">
                <input type="checkbox" checked={burialCap} onChange={(e) => setBurialCap(e.target.checked)} />
                保护帽/保护盒安装完好
              </label>
              <textarea
                rows={2}
                aria-label="点之记与现场照片备注"
                value={burialNote}
                onChange={(e) => setBurialNote(e.target.value)}
                className={inputClass}
              />
              <div className="pt-1 font-semibold text-ds-ink">
                埋设验收结论：{burialChecklistPassed ? '准予锁定初值入库' : '验收项未闭环，暂缓入库'}
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-ds-border-muted bg-ds-subtle p-3.5">
            <h4 className="text-[13px] font-semibold text-ds-ink">损坏测点换点衔接（Alias 累计变形连续性）</h4>
            <p className="mt-1 text-[11.5px] text-ds-muted">
              当监测点遭施工损毁需就近补埋新点时，自动衔接原累计值：累计变形 = 换点前末期累计 + (新点现测值 - 新点初值)。
            </p>
            <div className="mt-3 grid grid-cols-2 gap-2.5">
              <label className="text-[11.5px] text-ds-muted">
                原损坏测点号
                <input aria-label="原损坏测点号" value={origPointId} onChange={(e) => setOrigPointId(e.target.value)} className={inputClass} />
              </label>
              <label className="text-[11.5px] text-ds-muted">
                替代新点号
                <input aria-label="替代新点号" value={replPointId} onChange={(e) => setReplPointId(e.target.value)} className={inputClass} />
              </label>
              <label className="text-[11.5px] text-ds-muted">
                换点前末期累计 (mm)
                <input aria-label="换点前末期累计" value={lastCumMm} onChange={(e) => setLastCumMm(e.target.value)} className={inputClass} />
              </label>
              <label className="text-[11.5px] text-ds-muted">
                新点初值读数 (mm)
                <input aria-label="新点初值读数" value={newInitMm} onChange={(e) => setNewInitMm(e.target.value)} className={inputClass} />
              </label>
              <label className="col-span-2 text-[11.5px] text-ds-muted">
                新点当前实测读数 (mm)
                <input aria-label="新点当前实测读数" value={newCurrMm} onChange={(e) => setNewCurrMm(e.target.value)} className={inputClass} />
              </label>
            </div>
            {aliasResult ? (
              <div
                data-testid="field-alias-result"
                className="mt-3 rounded-lg border border-ds-border bg-ds-card p-3 text-[12px]"
              >
                <div className="font-semibold text-ds-ink">点位映射链：{aliasResult.aliasChain}</div>
                <div className="mt-1.5 tabular-nums text-ds-muted">
                  换点后增量：{aliasResult.delta.toFixed(3)} mm
                </div>
                <div className="mt-1 text-[13.5px] font-semibold tabular-nums text-accent">
                  衔接后连续累计变形：{aliasResult.continuous.toFixed(3)} mm
                </div>
                <div className="mt-1 font-mono text-[11px] text-ds-faint">{aliasResult.formula}</div>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Tab 4: Actionable Field Re-Measurement Work Order */}
      {activeTab === 'work-order' ? (
        <div className="grid gap-4" data-testid="field-panel-work-order">
          <div className="rounded-xl border border-ds-border-muted bg-ds-subtle p-3.5">
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <label className="text-[11.5px] text-ds-muted sm:col-span-2">
                项目名称
                <input aria-label="任务单项目名称" value={orderProjectName} onChange={(e) => setOrderProjectName(e.target.value)} className={inputClass} />
              </label>
              <div className="text-[11.5px] text-ds-muted">
                <span>新增项优先级</span>
                <div className="mt-1">
                  <AccessibleSelect<WorkOrderPriority>
                    ariaLabel="任务单优先级"
                    testId="field-order-priority-select"
                    value={draftPriority}
                    options={PRIORITY_OPTIONS}
                    onChange={setDraftPriority}
                  />
                </div>
              </div>
            </div>

            <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-5">
              <input placeholder="测站/测段（如 ST-03）" value={draftStationId} onChange={(e) => setDraftStationId(e.target.value)} className={inputClass} />
              <input placeholder="后视点（如 BM-02）" value={draftBacksights} onChange={(e) => setDraftBacksights(e.target.value)} className={inputClass} />
              <input placeholder="目标点（如 DB-08）" value={draftTargets} onChange={(e) => setDraftTargets(e.target.value)} className={inputClass} />
              <input placeholder="超限原因" value={draftReason} onChange={(e) => setDraftReason(e.target.value)} className={inputClass} />
              <button
                type="button"
                onClick={handleAddOrderItem}
                className="mt-1 inline-flex h-[32px] items-center justify-center gap-1 rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-ink hover:bg-ds-hover"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                加入任务单
              </button>
            </div>
            <input
              aria-label="复测限差要求"
              placeholder="复测限差要求（如 2C 互差 ≤ 13″）"
              value={draftTolerance}
              onChange={(e) => setDraftTolerance(e.target.value)}
              className={inputClass}
            />
          </div>

          <div className="rounded-xl border border-ds-border-muted bg-ds-subtle p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-[13px] font-semibold text-ds-ink">
                《外业复测任务单》预览 · {workOrderPreview.workOrderId}（{workOrderPreview.highestPriority}）
              </h4>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void copyText(workOrderPreview.markdownText, setOrderActionFeedback)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-2.5 py-1.5 text-[11.5px] font-medium text-ds-ink hover:bg-ds-hover"
                >
                  <ClipboardCopy className="h-3.5 w-3.5" aria-hidden="true" />
                  复制任务单
                </button>
                <button
                  type="button"
                  onClick={() => void copyText(workOrderPreview.imCardSummary, setOrderActionFeedback)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-2.5 py-1.5 text-[11.5px] font-medium text-ds-ink hover:bg-ds-hover"
                >
                  <ClipboardCopy className="h-3.5 w-3.5" aria-hidden="true" />
                  复制群发摘要
                </button>
                <button
                  type="button"
                  data-testid="field-push-work-order"
                  disabled={pushingOrder || orderItems.length === 0}
                  onClick={() => void handlePushOrder()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-[11.5px] font-semibold text-white hover:brightness-105 disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" aria-hidden="true" />
                  {pushingOrder ? '推送中…' : '推送至外业群'}
                </button>
              </div>
            </div>
            {orderActionFeedback ? (
              <div role="status" className="mt-2 rounded-lg bg-ds-card px-3 py-1.5 text-[11.5px] text-accent">
                {orderActionFeedback}
              </div>
            ) : null}
            <pre
              data-testid="field-work-order-markdown"
              className="mt-2.5 max-h-64 overflow-auto whitespace-pre-wrap rounded-lg border border-ds-border-muted bg-ds-card p-3 font-mono text-[11.5px] leading-5 text-ds-ink"
            >
              {workOrderPreview.markdownText}
            </pre>
          </div>
        </div>
      ) : null}

      {/* Tab 5: Offline Tunnel Field Companion Packet */}
      {activeTab === 'offline-packet' ? (
        <div className="grid gap-4" data-testid="field-panel-offline-packet">
          {/* Export section */}
          <div className="rounded-xl border border-ds-border-muted bg-ds-subtle p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-[13px] font-semibold text-ds-ink">
                  零信号隧道离线外业伴侣包生成（HTML + JSON）
                </h4>
                <p className="mt-0.5 text-[11.5px] text-ds-muted">
                  一键生成零 CDN 单文件移动端离线伴侣网页与 SHA-256 签名任务包，支持无网络隧道内查看放样点表、离线计算 i 角、安全核查及拍照留痕导出。
                </p>
              </div>
              <button
                type="button"
                data-testid="field-export-offline-packet-btn"
                onClick={handleBuildOfflinePacket}
                className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-[12px] font-semibold text-white hover:brightness-105"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                生成离线隧道作业包 (HTML + JSON)
              </button>
            </div>

            <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <label className="text-[11.5px] text-ds-muted">
                作业班次名称
                <input
                  aria-label="离线包班次名称"
                  value={offlineShiftName}
                  onChange={(e) => setOfflineShiftName(e.target.value)}
                  className={inputClass}
                />
              </label>
              <label className="text-[11.5px] text-ds-muted">
                隧道 / 作业区段名称
                <input
                  aria-label="隧道区段名称"
                  value={offlineTunnelSection}
                  onChange={(e) => setOfflineTunnelSection(e.target.value)}
                  className={inputClass}
                />
              </label>
              <label className="text-[11.5px] text-ds-muted">
                现场作业员（可选）
                <input
                  aria-label="离线包作业员"
                  value={offlineOperatorName}
                  onChange={(e) => setOfflineOperatorName(e.target.value)}
                  className={inputClass}
                />
              </label>
            </div>

            <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="text-[11.5px] text-ds-muted">
                <span>线路工况与规范体系</span>
                <div className="mt-1">
                  <AccessibleSelect<OfflineFieldLineType>
                    ariaLabel="离线包线路工况"
                    testId="field-offline-line-type-select"
                    value={offlineLineType}
                    options={OFFLINE_LINE_TYPE_OPTIONS}
                    onChange={setOfflineLineType}
                  />
                </div>
              </div>
              <div className="text-[11.5px] text-ds-muted">
                <span>监测 / 控制网等级</span>
                <div className="mt-1">
                  <AccessibleSelect<OfflineFieldMonitoringGrade>
                    ariaLabel="离线包监测等级"
                    testId="field-offline-grade-select"
                    value={offlineMonitoringGrade}
                    options={OFFLINE_GRADE_OPTIONS}
                    onChange={setOfflineMonitoringGrade}
                  />
                </div>
              </div>
            </div>

            <label className="mt-2.5 block text-[11.5px] text-ds-muted">
              可选放样点表 CSV 片段（点号, X北坐标m, Y东坐标m, 设计高程m, 备注；已解析 {parsedOfflineStakeoutPoints.length} 点）
              <textarea
                aria-label="放样点表 CSV 片段"
                rows={3}
                value={offlineStakeoutCsv}
                onChange={(e) => setOfflineStakeoutCsv(e.target.value)}
                placeholder="ZDC-01,3345120.452,512340.128,12.450,左线道床沉降点"
                className="mt-1 w-full rounded-lg border border-ds-border bg-ds-card p-2.5 font-mono text-[11.5px] text-ds-ink focus:border-accent focus:outline-none"
              />
            </label>

            {builtOfflinePacket ? (
              <div
                data-testid="field-offline-packet-preview"
                className="mt-3 rounded-xl border border-ds-border bg-ds-card p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-semibold text-ds-ink">
                    <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                    <span>母包已封装 · {builtOfflinePacket.packetJson.packetId}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      data-testid="field-download-offline-html-btn"
                      onClick={() =>
                        triggerTextDownload(
                          builtOfflinePacket.standaloneHtml,
                          builtOfflinePacket.suggestedHtmlFilename,
                          'text/html;charset=utf-8',
                          '离线伴侣网页'
                        )
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-2.5 py-1 text-[11.5px] font-semibold text-white hover:brightness-105"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      下载离线伴侣网页 (.html)
                    </button>
                    <button
                      type="button"
                      data-testid="field-download-offline-json-btn"
                      onClick={() =>
                        triggerTextDownload(
                          builtOfflinePacket.packetJsonText,
                          builtOfflinePacket.suggestedJsonFilename,
                          'application/json;charset=utf-8',
                          '任务包清单 JSON'
                        )
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-ds-border bg-ds-subtle px-2.5 py-1 text-[11.5px] font-medium text-ds-ink hover:bg-ds-hover"
                    >
                      <FileJson className="h-3.5 w-3.5" aria-hidden="true" />
                      下载任务包清单 (.json)
                    </button>
                    <button
                      type="button"
                      onClick={() => void copyText(builtOfflinePacket.packetJsonText, setOfflineExportFeedback)}
                      className="inline-flex items-center gap-1 rounded-lg border border-ds-border bg-ds-subtle px-2.5 py-1 text-[11.5px] font-medium text-ds-ink hover:bg-ds-hover"
                    >
                      <ClipboardCopy className="h-3.5 w-3.5" aria-hidden="true" />
                      复制清单 JSON
                    </button>
                  </div>
                </div>

                <div className="mt-2.5 rounded-lg border border-ds-border-muted bg-ds-subtle px-2.5 py-1.5 text-[11.5px]">
                  <span className="text-ds-muted">母包 SHA-256：</span>
                  <span data-testid="field-offline-packet-sha256" className="break-all font-mono text-ds-ink">
                    {builtOfflinePacket.manifestSha256}
                  </span>
                </div>

                <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div
                    data-testid="field-offline-checklist-count"
                    className="rounded-lg border border-ds-border-muted bg-ds-subtle px-2.5 py-1.5"
                  >
                    <div className="text-[11px] text-ds-muted">安全与开测前核查</div>
                    <div className="mt-0.5 font-semibold tabular-nums text-ds-ink">
                      {builtOfflinePacket.packetJson.checklistItems.length} 项
                    </div>
                  </div>
                  <div className="rounded-lg border border-ds-border-muted bg-ds-subtle px-2.5 py-1.5">
                    <div className="text-[11px] text-ds-muted">嵌入放样坐标点</div>
                    <div className="mt-0.5 font-semibold tabular-nums text-ds-ink">
                      {builtOfflinePacket.packetJson.stakeoutPoints.length} 点
                    </div>
                  </div>
                  <div className="rounded-lg border border-ds-border-muted bg-ds-subtle px-2.5 py-1.5">
                    <div className="text-[11px] text-ds-muted">离线规范条款</div>
                    <div className="mt-0.5 font-semibold tabular-nums text-ds-ink">
                      {builtOfflinePacket.packetJson.standardsSummary.length} 条
                    </div>
                  </div>
                  <div className="rounded-lg border border-ds-border-muted bg-ds-subtle px-2.5 py-1.5">
                    <div className="text-[11px] text-ds-muted">零 CDN 伴侣网页体积</div>
                    <div className="mt-0.5 font-semibold tabular-nums text-ds-ink">
                      {(builtOfflinePacket.standaloneHtml.length / 1024).toFixed(1)} KB
                    </div>
                  </div>
                </div>
                {offlineExportFeedback ? (
                  <div role="status" className="mt-2 text-[11.5px] text-accent">
                    {offlineExportFeedback}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          {/* Intake & SHA-256 verification section */}
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => void handleOfflineReturnDrop(e)}
            className="rounded-xl border border-dashed border-ds-border bg-ds-subtle p-3.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Upload className="h-4 w-4 text-accent" aria-hidden="true" />
                <div>
                  <h4 className="text-[13px] font-semibold text-ds-ink">
                    外业回传数据包核验与入库（SHA-256 防篡改 + 完整性门禁）
                  </h4>
                  <p className="text-[11.5px] text-ds-muted">
                    粘贴或拖入现场离线伴侣导出的 `.json` 回传数据包，自动复算 SHA-256、独立校验水准仪 i 角并核查气象/安全清单/埋设拍照完整性。
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="field-load-sample-return-btn"
                  onClick={handleLoadSampleOfflineReturn}
                  className="rounded-lg border border-ds-border bg-ds-card px-2.5 py-1 text-[11.5px] text-ds-muted hover:bg-ds-hover hover:text-ds-ink"
                >
                  载入合规回传示例
                </button>
                {offlineIntakeText ? (
                  <button
                    type="button"
                    onClick={() => {
                      setOfflineIntakeText('')
                      setOfflineIntakeFileName('')
                      setOfflineIntakeCopyMsg('')
                    }}
                    className="rounded-lg border border-ds-border bg-ds-card px-2.5 py-1 text-[11.5px] text-ds-muted hover:bg-ds-hover hover:text-ds-ink"
                  >
                    清空
                  </button>
                ) : null}
              </div>
            </div>

            {builtOfflinePacket ? (
              <label className="mt-2.5 inline-flex items-center gap-2 text-[11.5px] text-ds-muted">
                <input
                  type="checkbox"
                  checked={offlineStrictParentLink}
                  onChange={(e) => setOfflineStrictParentLink(e.target.checked)}
                />
                严格核对当前已生成母包 SHA-256（{builtOfflinePacket.manifestSha256.slice(0, 12)}…）
              </label>
            ) : null}

            <textarea
              data-testid="field-intake-offline-packet-input"
              aria-label="离线回传数据包 JSON"
              rows={5}
              value={offlineIntakeText}
              onChange={(e) => setOfflineIntakeText(e.target.value)}
              placeholder='在此粘贴或拖入离线隧道伴侣导出的 .json 回传数据包（OfflineFieldReturnPacketV1）...'
              className="mt-2.5 w-full rounded-lg border border-ds-border bg-ds-card p-2.5 font-mono text-[11.5px] text-ds-ink focus:border-accent focus:outline-none"
            />
            {offlineIntakeFileName ? (
              <div className="mt-1 text-[11px] text-ds-muted">当前文件：{offlineIntakeFileName}</div>
            ) : null}

            {offlineIntakeReport ? (
              <div
                data-testid="field-intake-offline-packet-result"
                className={`mt-3 rounded-xl border p-3.5 ${
                  offlineIntakeReport.verdict === 'BLOCKED'
                    ? 'border-red-300 bg-red-50 text-red-900 dark:border-red-500/40 dark:bg-red-500/15 dark:text-red-100'
                    : offlineIntakeReport.verdict === 'WARNING'
                      ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-100'
                      : 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-100'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-semibold">
                    {offlineIntakeReport.verdict === 'BLOCKED' ? (
                      <XCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                    ) : offlineIntakeReport.verdict === 'WARNING' ? (
                      <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                    ) : (
                      <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                    )}
                    <span
                      data-testid="field-intake-verdict-badge"
                      className="inline-flex rounded-full border border-current/30 bg-ds-card px-2.5 py-0.5 text-[11.5px] font-bold"
                    >
                      {offlineIntakeReport.verdict === 'PASS'
                        ? 'PASS · 核验通过'
                        : offlineIntakeReport.verdict === 'WARNING'
                          ? 'WARNING · 完整性告警'
                          : 'BLOCKED · 核验阻断'}
                    </span>
                    <span className="text-[12px]">
                      SHA-256：{offlineIntakeReport.signatureValid ? '防篡改通过' : '校验失败'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void copyText(offlineIntakeReport.markdownSummary, setOfflineIntakeCopyMsg)}
                    className="inline-flex items-center gap-1 rounded-lg border border-current/25 bg-ds-card px-2.5 py-1 text-[11.5px] font-medium text-ds-ink hover:bg-ds-hover"
                  >
                    <ClipboardCopy className="h-3.5 w-3.5" aria-hidden="true" />
                    复制归档验收单
                  </button>
                </div>

                <p className="mt-2 rounded-lg bg-ds-card/85 px-3 py-2 text-[12px] font-medium text-ds-ink">
                  {offlineIntakeReport.summaryZh}
                </p>
                {offlineIntakeCopyMsg ? <p className="mt-1 text-[11px]">{offlineIntakeCopyMsg}</p> : null}

                {offlineIntakeReport.schemaValid ? (
                  <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <div className="rounded-lg border border-ds-border-muted bg-ds-card px-2.5 py-1.5 text-[11.5px] text-ds-ink">
                      <div className="text-ds-muted">洞内气象</div>
                      <div className="mt-0.5 font-semibold">
                        {offlineIntakeReport.completenessGates.meteorologyComplete ? '完整' : '缺失告警'}
                      </div>
                    </div>
                    <div className="rounded-lg border border-ds-border-muted bg-ds-card px-2.5 py-1.5 text-[11.5px] text-ds-ink">
                      <div className="text-ds-muted">水准仪 i 角</div>
                      <div className="mt-0.5 font-semibold">
                        {!offlineIntakeReport.completenessGates.iAngleCheckPresent
                          ? '未记录'
                          : offlineIntakeReport.completenessGates.iAngleCheckAllPassed
                            ? `合格 (${offlineIntakeReport.iAngleValidations.length} 组)`
                            : '超限阻断'}
                      </div>
                    </div>
                    <div className="rounded-lg border border-ds-border-muted bg-ds-card px-2.5 py-1.5 text-[11.5px] text-ds-ink">
                      <div className="text-ds-muted">安全核查清单</div>
                      <div className="mt-0.5 font-semibold tabular-nums">
                        {offlineIntakeReport.completenessGates.checkedSafetyCount}/
                        {offlineIntakeReport.completenessGates.totalSafetyCount} 已确认
                      </div>
                    </div>
                    <div className="rounded-lg border border-ds-border-muted bg-ds-card px-2.5 py-1.5 text-[11.5px] text-ds-ink">
                      <div className="text-ds-muted">埋设拍照留痕</div>
                      <div className="mt-0.5 font-semibold tabular-nums">
                        {offlineIntakeReport.completenessGates.burialPhotoCount}/
                        {offlineIntakeReport.completenessGates.burialInspectionCount} 已附照片
                      </div>
                    </div>
                  </div>
                ) : null}

                {offlineIntakeReport.findings.length > 0 ? (
                  <ul className="mt-2.5 space-y-1 rounded-lg border border-ds-border-muted bg-ds-card p-2.5 text-[11.5px] text-ds-ink">
                    {offlineIntakeReport.findings.map((finding, idx) => (
                      <li key={`${finding.code}-${idx}`} className="flex items-start gap-2">
                        <span
                          className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-semibold ${
                            finding.severity === 'blocking'
                              ? 'bg-red-500/15 text-red-700 dark:text-red-300'
                              : 'bg-amber-500/15 text-amber-800 dark:text-amber-200'
                          }`}
                        >
                          {finding.severity === 'blocking' ? '阻断' : '告警'}
                        </span>
                        <span>
                          <strong>{finding.titleZh}</strong>：{finding.detailZh}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}

                <pre
                  data-testid="field-intake-markdown-summary"
                  className="mt-2.5 max-h-56 overflow-auto whitespace-pre-wrap rounded-lg border border-ds-border-muted bg-ds-card p-2.5 font-mono text-[11px] leading-5 text-ds-ink"
                >
                  {offlineIntakeReport.markdownSummary}
                </pre>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </section>
  )
}
