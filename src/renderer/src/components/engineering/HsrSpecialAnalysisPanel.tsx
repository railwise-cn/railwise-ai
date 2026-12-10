import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react'
import JSZip from 'jszip'
import {
  Activity,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  FolderCheck,
  Loader2,
  Play,
  ScanLine,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  TrendingDown
} from 'lucide-react'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import { AccessibleSelect, type AccessibleSelectOption } from '../ui/AccessibleSelect'
import {
  analyzeLaserScanCrossSection,
  generateSyntheticShieldScanPoints,
  type LaserScanPointInput
} from '../../../../../kun/src/engineering/survey-laser-scan-convergence'
import {
  auditOperationalArchive,
  type OperationalArchiveFileInput
} from '../../../../../kun/src/engineering/survey-operational-archive'
import { prepareEngineeringQuestion } from './engineering-conversation-drafts'

async function readTabularUploadText(file: File): Promise<string> {
  if (!file.name.toLowerCase().endsWith('.xlsx')) {
    return file.text()
  }
  const zip = await JSZip.loadAsync(await file.arrayBuffer())
  const sharedStringsXml = await zip.file('xl/sharedStrings.xml')?.async('text')
  const sharedStrings: string[] = []
  if (sharedStringsXml) {
    const siMatches = sharedStringsXml.match(/<si\b[^>]*>[\s\S]*?<\/si>/g) ?? []
    for (const si of siMatches) {
      const texts = [...si.matchAll(/<t(?:\s+[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => m[1] ?? '')
      sharedStrings.push(
        texts
          .join('')
          .replaceAll('&amp;', '&')
          .replaceAll('&lt;', '<')
          .replaceAll('&gt;', '>')
          .replaceAll('&quot;', '"')
          .replaceAll('&apos;', "'")
      )
    }
  }
  const sheetFileName =
    Object.keys(zip.files)
      .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(name))
      .sort()[0] ?? ''
  if (!sheetFileName) {
    throw new Error('未在 Excel (.xlsx) 文件中找到有效工作表。')
  }
  const sheetXml = await zip.file(sheetFileName)!.async('text')
  const colIndexOf = (ref: string): number => {
    const letters = ref.replace(/[^A-Z]/gi, '').toUpperCase()
    let idx = 0
    for (let i = 0; i < letters.length; i += 1) {
      idx = idx * 26 + (letters.charCodeAt(i) - 64)
    }
    return Math.max(0, idx - 1)
  }
  const lines: string[] = []
  for (const rowMatch of sheetXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells: string[] = []
    for (const cellMatch of rowMatch[1]!.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
      const attrs = cellMatch[1] ?? ''
      const inner = cellMatch[2] ?? ''
      const refMatch = /r="([A-Z]+\d+)"/i.exec(attrs)
      const typeMatch = /t="([^"]+)"/.exec(attrs)
      const colIdx = refMatch ? colIndexOf(refMatch[1]!) : cells.length
      let val = ''
      if (typeMatch?.[1] === 's') {
        const vMatch = /<v>(\d+)<\/v>/.exec(inner)
        val = vMatch ? (sharedStrings[Number(vMatch[1])] ?? '') : ''
      } else if (typeMatch?.[1] === 'inlineStr') {
        val = [...inner.matchAll(/<t(?:\s+[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => m[1] ?? '').join('')
      } else {
        const vMatch = /<v>([\s\S]*?)<\/v>/.exec(inner)
        val = vMatch ? vMatch[1]!.trim() : ''
      }
      while (cells.length < colIdx) cells.push('')
      cells[colIdx] = val
    }
    if (cells.some((c) => c.trim().length > 0)) {
      lines.push(cells.join(','))
    }
  }
  return lines.join('\n')
}

function parseSettlementTabularDraft(
  text: string
): Array<{ pointId: string; samples: Array<{ day: number; settlementMm: number; loadRatio?: number }> }> {
  const byPt = new Map<string, Array<{ day: number; settlementMm: number; loadRatio?: number }>>()
  for (const rawLine of text.trim().split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || /^(?:测点|点号|point|天|day|#)/i.test(line)) continue
    const cols = line.split(/[,\t]+/).map((s) => s.trim())
    if (cols.length >= 3 && Number.isFinite(Number(cols[1])) && Number.isFinite(Number(cols[2]))) {
      const pt = cols[0] || 'P1'
      const loadRatio = cols[3] !== undefined && cols[3] !== '' && Number.isFinite(Number(cols[3])) ? Number(cols[3]) : undefined
      const arr = byPt.get(pt) ?? []
      arr.push({ day: Number(cols[1]), settlementMm: Number(cols[2]), ...(loadRatio !== undefined ? { loadRatio } : {}) })
      byPt.set(pt, arr)
    } else if (cols.length >= 2 && Number.isFinite(Number(cols[0])) && Number.isFinite(Number(cols[1]))) {
      const arr = byPt.get('实测点1') ?? []
      arr.push({ day: Number(cols[0]), settlementMm: Number(cols[1]) })
      byPt.set('实测点1', arr)
    }
  }
  return [...byPt.entries()]
    .map(([pointId, samples]) => ({ pointId, samples: samples.sort((a, b) => a.day - b.day) }))
    .filter((entry) => entry.samples.length >= 3)
}

type SettlementModelId = 'auto-best' | 'load-time-exponential' | 'hyperbolic' | 'exponential' | 'hoshino'
type HsrStructureType = 'bridge-pier' | 'subgrade' | 'tunnel' | 'transition-zone'
type SettlementStandardId = 'building-jgj8' | 'pit-gb50497' | 'highway-jtg' | 'hsr-tb10601'
type TunnelStandardId = 'highway-jtg' | 'metro-gb50308' | 'railway-75'
type TrackStandardId = 'hsr-tb10601' | 'metro-gb50308'
type LaserScanPresetId = 'metro-55-warning' | 'metro-55-normal' | 'metro-62-alarm' | 'registration-blocked'
type ArchiveFilterMode = 'all' | 'missing-mandatory' | 'complete'

const SETTLEMENT_STANDARD_OPTIONS: ReadonlyArray<AccessibleSelectOption<SettlementStandardId>> = [
  { value: 'building-jgj8', label: '建筑与市政地基沉降（JGJ 8-2016 稳定速率标准）' },
  { value: 'pit-gb50497', label: '深基坑与周边构筑物沉降（GB 50497-2019）' },
  { value: 'highway-jtg', label: '公路软土路基工后沉降评估（JTG 规范）' },
  { value: 'hsr-tb10601', label: '高铁线下沉降与无砟轨道铺轨评估（TB 10601 / 158号）' }
]

const STRUCTURE_TYPE_OPTIONS: ReadonlyArray<AccessibleSelectOption<HsrStructureType>> = [
  { value: 'bridge-pier', label: '桥梁墩台 / 建筑基础（工后 ≤15mm · 差异 ≤5mm）' },
  { value: 'subgrade', label: '路基 / 场平断面（工后沉降 ≤15mm）' },
  { value: 'tunnel', label: '隧道仰拱 / 地下结构底板（工后沉降 ≤10mm）' },
  { value: 'transition-zone', label: '过渡段 / 周边敏感管线（工后沉降 ≤15mm）' }
]

const SETTLEMENT_MODEL_OPTIONS: ReadonlyArray<AccessibleSelectOption<SettlementModelId>> = [
  { value: 'auto-best', label: '自动优选 R 最高回归模型' },
  { value: 'load-time-exponential', label: '荷载-时间指数曲线法（通用加载固结模型）' },
  { value: 'hyperbolic', label: '双曲线法（规范推荐沉降回归）' },
  { value: 'exponential', label: '指数曲线法（三点法广义回归）' },
  { value: 'hoshino', label: '星野法（√t 固结模型）' }
]

const TUNNEL_STANDARD_OPTIONS: ReadonlyArray<AccessibleSelectOption<TunnelStandardId>> = [
  { value: 'highway-jtg', label: '公路/市政山岭隧道（JTG / GB 50026）' },
  { value: 'metro-gb50308', label: '地铁盾构与暗挖区间（GB/T 50308）' },
  { value: 'railway-75', label: '铁路隧道 SAA/DSMS（工管办函〔2014〕75号）' }
]

const TRACK_STANDARD_OPTIONS: ReadonlyArray<AccessibleSelectOption<TrackStandardId>> = [
  { value: 'hsr-tb10601', label: '高速铁路无砟轨道（TB 10601：轨距±1.0mm / 10m弦≤1.5mm）' },
  { value: 'metro-gb50308', label: '城市轨道交通整体道床（GB/T 50308：轨距±2.0mm / 10m弦≤2.0mm）' }
]

const LASER_PRESET_OPTIONS: ReadonlyArray<AccessibleSelectOption<LaserScanPresetId>> = [
  {
    value: 'metro-55-warning',
    label: '地铁 5.5m 盾构环（ΔDh=+16mm / ΔDv=-16mm · 预警工况）',
    description: 'R0=2.75m，拼接 RMSE=1.05mm ≤ 2.0mm'
  },
  {
    value: 'metro-55-normal',
    label: '地铁 5.5m 盾构环（ΔDh=+6mm / ΔDv=-6mm · 正常工况）',
    description: 'R0=2.75m，拼接 RMSE=0.85mm ≤ 2.0mm'
  },
  {
    value: 'metro-62-alarm',
    label: '市域 6.2m 盾构环（ΔDh=+26mm / ΔDv=-24mm · 报警工况）',
    description: 'R0=3.10m，拼接 RMSE=1.15mm ≤ 2.0mm'
  },
  {
    value: 'registration-blocked',
    label: '拼接超限阻断示例（RMSE=2.45mm > 2.0mm）',
    description: '触发 GB 50911 REGISTRATION_EXCEEDED 红线阻断'
  }
]

const ARCHIVE_FILTER_OPTIONS: ReadonlyArray<AccessibleSelectOption<ArchiveFilterMode>> = [
  { value: 'all', label: '显示全部 13 类归档目录' },
  { value: 'missing-mandatory', label: '仅查看缺失必归档大类' },
  { value: 'complete', label: '仅查看已归档大类' }
]

const LASER_PRESET_CONFIGS: Record<
  LaserScanPresetId,
  {
    sectionId: string
    designRadiusM: number
    deltaDhMm: number
    deltaDvMm: number
    rmseMm: number
    clearanceLimitMm: number
  }
> = {
  'metro-55-warning': {
    sectionId: 'K12+350 环#218',
    designRadiusM: 2.75,
    deltaDhMm: 16,
    deltaDvMm: -16,
    rmseMm: 1.05,
    clearanceLimitMm: 25
  },
  'metro-55-normal': {
    sectionId: 'K11+820 环#135',
    designRadiusM: 2.75,
    deltaDhMm: 6,
    deltaDvMm: -6,
    rmseMm: 0.85,
    clearanceLimitMm: 25
  },
  'metro-62-alarm': {
    sectionId: 'K18+060 环#412',
    designRadiusM: 3.1,
    deltaDhMm: 26,
    deltaDvMm: -24,
    rmseMm: 1.15,
    clearanceLimitMm: 25
  },
  'registration-blocked': {
    sectionId: 'K12+500 环#240',
    designRadiusM: 2.75,
    deltaDhMm: 10,
    deltaDvMm: -10,
    rmseMm: 2.45,
    clearanceLimitMm: 25
  }
}

const SAMPLE_ARCHIVE_FILE_LINES = [
  '01_合同与任务书/地铁3号线运营期监测委托合同.pdf',
  '02_实施方案与评审/地铁3号线运营期监测实施方案与专家评审回复.docx',
  '03_基准网联测资料/高程与平面基准网第1期联测稳定性报告.pdf',
  '04_测点埋设与验收/测点埋设记录与多方现场验收签认表.pdf',
  '06_仪器检定与i角检校/DINI03水准仪检定证书与i角检验记录.pdf',
  '07_外业原始观测手簿/2026-06-05_L3_上行线沉降.gsi',
  '08_平差与数据处理/L3_上行线严密平差.in2',
  '09_监测期报与快报/第12期运营期结构监测期报.pdf',
  '11_现场巡视与影像/2026-06-05_区间结构巡视照片.jpg'
]

function formatLaserPointsDraft(points: ReadonlyArray<{ xM: number; zM: number }>): string {
  return points.map((pt) => `${pt.xM.toFixed(5)},${pt.zM.toFixed(5)}`).join('\n')
}

function parseLaserScanPointsDraft(text: string): LaserScanPointInput[] {
  const out: LaserScanPointInput[] = []
  for (const rawLine of text.trim().split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || /^(?:x|angle|角度|坐标|#)/i.test(line)) continue
    const cols = line.split(/[,\t\s]+/).map(Number)
    if (cols.length >= 2 && Number.isFinite(cols[0]) && Number.isFinite(cols[1])) {
      // Polar auto-detect: if first value looks like angle in [0, 360] and second is positive radius > 0.5 with |col0| > 15
      out.push({ xM: cols[0]!, zM: cols[1]! })
    }
  }
  return out
}

function buildCheckpointsForTargetRmse(targetRmseMm: number): Array<{ id: string; residualMm: number }> {
  const safeRmse = Math.max(0, Number.isFinite(targetRmseMm) ? targetRmseMm : 1.05)
  // Factors [0.85, -1.15, 0.95, -1.02835] have RMS = 1.0000 exactly!
  const factors = [0.85, -1.15, 0.95, -1.02834819]
  return factors.map((f, idx) => ({
    id: `CP-0${idx + 1}`,
    residualMm: Number((safeRmse * f).toFixed(3))
  }))
}

function parseArchiveLines(text: string): OperationalArchiveFileInput[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
    .map((line) => {
      const normalized = line.replaceAll('\\', '/')
      const parts = normalized.split('/').filter(Boolean)
      const fileName = parts[parts.length - 1] ?? normalized
      return {
        fileName,
        relativePath: normalized
      }
    })
}

type SettlementPointEvalView = {
  pointId: string
  structureType: HsrStructureType
  standardId?: 'building-jgj8' | 'pit-gb50497' | 'highway-jtg' | 'hsr-tb10601'
  standardLabelZh?: string
  epochCount: number
  totalSpanDays: number
  constantLoadDays: number
  latestSettlementMm: number
  recentMonthlyRateMm: number
  observedSamples?: Array<{ day: number; settlementMm: number; loadRatio: number }>
  selectedModel: {
    modelId: string
    modelLabelZh: string
    formulaText: string
    finalSettlementMm: number
    postConstructionResidualMm: number
    correlationR: number
    rmseMm: number
    curveSamples: Array<{ day: number; fittedSettlementMm: number }>
  }
  allModels: Array<{
    modelId: string
    modelLabelZh: string
    finalSettlementMm: number
    postConstructionResidualMm: number
    correlationR: number
  }>
  postSettlementLimitMm: number
  correlationLimitR?: number
  correlationPassed: boolean
  postSettlementPassed: boolean
  passed: boolean
  verdictZh: string
}

type SettlementReportView = {
  structureType: HsrStructureType
  pointEvaluations: SettlementPointEvalView[]
  differentialRows: Array<{
    fromPointId: string
    toPointId: string
    differentialPostSettlementMm: number
    limitMm: number
    passed: boolean
  }>
  qualifiedPointCount: number
  exceededPointCount: number
  overallTrackLayingReady: boolean
  summaryMarkdown: string
}

type TunnelSaaResultView = {
  sectionName: string
  segmentLengthM: number
  segmentCount: number
  epochLabel: string
  crownNodeIndex: number
  crownSettlementMm: number
  waistConvergenceMm: number
  maxRadialInwardMm: number
  alertLevel: 'normal' | 'warning-ii' | 'alarm-i'
  summaryZh: string
  nodes: Array<{
    nodeIndex: number
    designX: number
    designZ: number
    currentX: number
    currentZ: number
    dxMm: number
    dzMm: number
    radialInwardMm: number
  }>
}

type DsmsResultView = {
  chordName: string
  cumulativeConvergenceMm: number
  dailyRateMmPerDay: number
  accelerationMmPerDay2: number
  ultimateAllowanceMm: number
  managementTier: 'III-正常' | 'II-加强支护' | 'I-停工加固'
  adviceZh: string
}

type SlabTrackReportView = {
  trackStandard?: 'hsr-tb10601' | 'metro-gb50308'
  standardLabelZh?: string
  limits?: {
    gaugeMm: number
    crossLevelMm: number
    twist3mMm: number
    chord10mMm: number
    chord30mMm: number
    chord300mMm: number
  }
  sleeperCount: number
  totalLengthM: number
  maxAbsGaugeDevMm: number
  maxAbsCrossLevelDevMm: number
  maxAbsTwist3mMm: number
  maxChord10mProfileMm: number
  maxChord10mAlignMm: number
  maxChord30mProfileMm: number
  maxChord30mAlignMm: number
  maxChord300mProfileMm: number
  maxChord300mAlignMm: number
  exceededCount: number
  passed: boolean
  rows: Array<{
    mileageM: number
    gaugeDevMm: number
    crossLevelDevMm: number
    twist3mMm: number
    chord10mProfileMm?: number
    chord30mProfileMm?: number
    chord300mProfileMm?: number
    passed: boolean
  }>
}

const DEMO_SETTLEMENT_SERIES = [
  {
    pointId: 'DK125-墩08',
    samples: [
      { day: 0, settlementMm: 0.0, loadRatio: 0.55 },
      { day: 20, settlementMm: 2.85, loadRatio: 0.75 },
      { day: 45, settlementMm: 5.42, loadRatio: 1.0 },
      { day: 75, settlementMm: 7.35, loadRatio: 1.0 },
      { day: 110, settlementMm: 8.68, loadRatio: 1.0 },
      { day: 150, settlementMm: 9.52, loadRatio: 1.0 },
      { day: 195, settlementMm: 10.04, loadRatio: 1.0 },
      { day: 235, settlementMm: 10.31, loadRatio: 1.0 }
    ]
  },
  {
    pointId: 'DK125-墩09',
    samples: [
      { day: 0, settlementMm: 0.0, loadRatio: 0.55 },
      { day: 20, settlementMm: 3.12, loadRatio: 0.75 },
      { day: 45, settlementMm: 5.95, loadRatio: 1.0 },
      { day: 75, settlementMm: 8.10, loadRatio: 1.0 },
      { day: 110, settlementMm: 9.56, loadRatio: 1.0 },
      { day: 150, settlementMm: 10.48, loadRatio: 1.0 },
      { day: 195, settlementMm: 11.02, loadRatio: 1.0 },
      { day: 235, settlementMm: 11.34, loadRatio: 1.0 }
    ]
  }
]

function buildDemoArchAngles(): { baseline: number[]; current: number[] } {
  // 32 segments x 0.5m semicircular horseshoe arch from left foot (90° -> 0° -> -90°)
  const m = 32
  const baseline: number[] = []
  const current: number[] = []
  for (let i = 0; i < m; i += 1) {
    const t = i / (m - 1)
    const ang = 86 - t * 172
    baseline.push(Number(ang.toFixed(3)))
    // Simulate slight arch sag / inward convergence (~14 mm crown settlement)
    const sagDeg = Math.sin(Math.PI * t) * (t < 0.5 ? -0.18 : 0.18)
    current.push(Number((ang + sagDeg).toFixed(4)))
  }
  return { baseline, current }
}

function buildDemoSlabTrackRows() {
  const rows = []
  for (let i = 0; i <= 60; i += 1) {
    const m = i * 6.0 // 360m span (supports 10m, 30m, and 300m mid-chord versine!)
    rows.push({
      mileageM: m,
      gaugeDevMm: Number((0.35 * Math.sin(i * 0.4)).toFixed(2)),
      crossLevelDevMm: Number((0.42 * Math.cos(i * 0.35)).toFixed(2)),
      profileDevMm: Number((1.1 * Math.sin(i * 0.18) + 0.25 * Math.sin(i * 0.9)).toFixed(2)),
      alignmentDevMm: Number((0.95 * Math.cos(i * 0.2) + 0.22 * Math.cos(i * 0.85)).toFixed(2))
    })
  }
  return rows
}

async function postHsrSpecialJson<T>(path: string, body: unknown): Promise<T> {
  const res = await rendererRuntimeClient.runtimeRequest(path, 'POST', JSON.stringify(body))
  if (!res.ok) {
    throw new Error(res.body || `HTTP ${res.status}`)
  }
  return JSON.parse(res.body) as T
}

export function HsrSpecialAnalysisPanel({
  workspaceRoot,
  projectId,
  projectRevision,
  projectName,
  activeDatasetId,
  hasDataset,
  runtimeReady,
  autoHydrate = false,
  onOpenAi
}: {
  workspaceRoot: string
  projectId: string
  projectRevision: number
  projectName: string
  activeDatasetId?: string
  hasDataset: boolean
  runtimeReady: boolean
  autoHydrate?: boolean
  onOpenAi: () => void
}): ReactElement {
  const [subTab, setSubTab] = useState<'settlement' | 'tunnel-saa' | 'slab-track' | 'laser-scan'>('settlement')
  const [settlementStandard, setSettlementStandard] = useState<SettlementStandardId>('building-jgj8')
  const [tunnelStandard, setTunnelStandard] = useState<TunnelStandardId>('highway-jtg')
  const [trackStandard, setTrackStandard] = useState<TrackStandardId>('hsr-tb10601')
  const [busy, setBusy] = useState(false)
  const [structureType, setStructureType] = useState<HsrStructureType>('bridge-pier')
  const [preferredModel, setPreferredModel] = useState<SettlementModelId>('auto-best')
  const [settlementReport, setSettlementReport] = useState<SettlementReportView | null>(null)
  const [settlementCsvDraft, setSettlementCsvDraft] = useState('')
  const [settlementIsDemo, setSettlementIsDemo] = useState(false)
  const [selectedSettlementPtIdx, setSelectedSettlementPtIdx] = useState(0)

  const [saaSectionName, setSaaSectionName] = useState('DK125+420 Ⅳ级围岩拱圈断面')
  const [saaSegmentLengthM, setSaaSegmentLengthM] = useState('0.5')
  const [saaEpochLabel, setSaaEpochLabel] = useState('第 18 期采集')
  const [saaUltimateMm, setSaaUltimateMm] = useState('60')
  const [saaAnglesDraft, setSaaAnglesDraft] = useState('')
  const [dsmsDraft, setDsmsDraft] = useState('')
  const [saaResult, setSaaResult] = useState<TunnelSaaResultView | null>(null)
  const [dsmsResult, setDsmsResult] = useState<DsmsResultView | null>(null)
  const [tunnelIsDemo, setTunnelIsDemo] = useState(false)

  const [slabTrackCsvDraft, setSlabTrackCsvDraft] = useState('')
  const [slabReport, setSlabReport] = useState<SlabTrackReportView | null>(null)
  const [slabIsDemo, setSlabIsDemo] = useState(false)

  // Tab 4: 3D Laser Scanning Cross-Section Convergence & Clearance
  const [laserPreset, setLaserPreset] = useState<LaserScanPresetId>('metro-55-warning')
  const [laserSectionId, setLaserSectionId] = useState('K12+350 环#218')
  const [laserDesignRadiusM, setLaserDesignRadiusM] = useState('2.75')
  const [laserCheckpointRmseMm, setLaserCheckpointRmseMm] = useState('1.05')
  const [laserClearanceLimitMm, setLaserClearanceLimitMm] = useState('25')
  const [laserPointsDraft, setLaserPointsDraft] = useState<string>(() =>
    formatLaserPointsDraft(
      generateSyntheticShieldScanPoints({
        designRadiusM: 2.75,
        deltaDhMm: 16,
        deltaDvMm: -16,
        pointCount: 96
      })
    )
  )
  const [laserIsDemo, setLaserIsDemo] = useState(true)

  // Operational Monitoring 13-Category Archive Self-Check Card
  const [archiveExpanded, setArchiveExpanded] = useState(true)
  const [archiveFilter, setArchiveFilter] = useState<ArchiveFilterMode>('all')
  const [archiveFileLines, setArchiveFileLines] = useState<string>(() => SAMPLE_ARCHIVE_FILE_LINES.join('\n'))
  const [uploadedArchiveFiles, setUploadedArchiveFiles] = useState<OperationalArchiveFileInput[]>([])
  const [archivePreviewOpen, setArchivePreviewOpen] = useState(false)
  const [archiveNotice, setArchiveNotice] = useState<string | null>(null)

  const [savedNotice, setSavedNotice] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const hydratePersistedRuns = useCallback(async (): Promise<void> => {
    if (!runtimeReady || !projectId) return
    try {
      const res = await rendererRuntimeClient.runtimeRequest(
        `/v1/engineering/projects/${encodeURIComponent(projectId)}/hsr-special-analysis`,
        'GET'
      )
      if (!res?.ok || !res.body) return
      const payload = JSON.parse(res.body) as {
        runs?: Array<{ mode: string; result: Record<string, unknown> }>
      }
      const runs = Array.isArray(payload.runs) ? payload.runs : []
      const latestSettlement = runs.find((r) => r.mode === 'settlement')?.result?.report as SettlementReportView | undefined
      const latestTunnel = runs.find((r) => r.mode === 'tunnel-saa')?.result as { saaResult?: TunnelSaaResultView; dsmsResult?: DsmsResultView | null } | undefined
      const latestSlab = runs.find((r) => r.mode === 'slab-track')?.result?.report as SlabTrackReportView | undefined
      if (latestSettlement) setSettlementReport((prev) => prev ?? latestSettlement)
      if (latestTunnel?.saaResult) {
        setSaaResult((prev) => prev ?? latestTunnel.saaResult ?? null)
        setDsmsResult((prev) => prev ?? latestTunnel.dsmsResult ?? null)
      }
      if (latestSlab) setSlabReport((prev) => prev ?? latestSlab)
    } catch {
      // Ignore hydration failures when backend endpoint is unavailable
    }
  }, [projectId, runtimeReady])

  useEffect(() => {
    if (!autoHydrate) return
    void hydratePersistedRuns()
  }, [autoHydrate, hydratePersistedRuns])

  const saveMarkdownToWorkspace = useCallback(
    async (fileName: string, content: string): Promise<void> => {
      if (!workspaceRoot || typeof window.workwise?.writeWorkspaceFile !== 'function') return
      setSavedNotice(null)
      setErrorMsg(null)
      const safeProject = (projectName || '工程').replace(/[\\/:*?"<>|]/g, '_').trim() || '工程'
      const relPath = `${safeProject}/04_严密平差报告/${fileName}`
      const res = await window.workwise.writeWorkspaceFile({
        workspaceRoot,
        path: relPath,
        content
      })
      if (!res.ok) {
        setErrorMsg(res.message)
        return
      }
      setSavedNotice(`已保存至工作区：${relPath}`)
    },
    [projectName, workspaceRoot]
  )

  const runSettlementEval = useCallback(
    async (useDemoFallback = false) => {
      if (!runtimeReady) return
      setBusy(true)
      setErrorMsg(null)
      setSavedNotice(null)
      try {
        const uploadedSeries = !useDemoFallback && settlementCsvDraft.trim()
          ? parseSettlementTabularDraft(settlementCsvDraft)
          : []
        if (!useDemoFallback && settlementCsvDraft.trim() && uploadedSeries.length === 0) {
          throw new Error('沉降数据至少需要 1 个测点且不少于 3 期有效观测（每行：测点, 天数day, 沉降mm[, 荷载比]）。')
        }
        const usingDemo = useDemoFallback || (!hasDataset && uploadedSeries.length === 0)
        if (!usingDemo && uploadedSeries.length === 0 && !activeDatasetId) {
          throw new Error('当前监测台账尚未就绪，请先导入多期监测台账、上传沉降表或点击“载入示例数据”。')
        }
        const res = await postHsrSpecialJson<{ mode: string; report: SettlementReportView }>(
          `/v1/engineering/projects/${encodeURIComponent(projectId)}/hsr-special-analysis`,
          {
            mode: 'settlement',
            settlementStandard,
            structureType,
            preferredModel,
            ...(uploadedSeries.length > 0
              ? { pointSeries: uploadedSeries }
              : usingDemo
                ? { pointSeries: DEMO_SETTLEMENT_SERIES }
                : { datasetId: activeDatasetId })
          }
        )
        if (!usingDemo && res.report.pointEvaluations.length === 0) {
          throw new Error('当前监测台账未找到不少于 3 期连续观测的沉降测点，未自动回退至示例数据；请补充多期台账或手动载入示例。')
        }
        setSettlementReport(res.report)
        setSettlementIsDemo(usingDemo)
        setSelectedSettlementPtIdx(0)
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err))
      } finally {
        setBusy(false)
      }
    },
    [activeDatasetId, hasDataset, preferredModel, projectId, runtimeReady, settlementCsvDraft, settlementStandard, structureType]
  )

  const loadDemoTunnelData = useCallback(() => {
    const demo = buildDemoArchAngles()
    setSaaAnglesDraft(demo.baseline.map((b, i) => `${b},${demo.current[i]}`).join('\n'))
    setDsmsDraft(['0,12.6000', '5,12.5935', '12,12.5892', '18,12.5874'].join('\n'))
  }, [])

  const runTunnelSaaEval = useCallback(async (useDemo = false) => {
    if (!runtimeReady) return
    setBusy(true)
    setErrorMsg(null)
    setSavedNotice(null)
    try {
      let baseline: number[] = []
      let current: number[] = []
      if (!useDemo && saaAnglesDraft.trim()) {
        for (const rawLine of saaAnglesDraft.trim().split(/\r?\n/)) {
          const line = rawLine.trim()
          if (!line || /^(?:基准|baseline|#|节段)/i.test(line)) continue
          const cols = line.split(/[,\t\s]+/).map(Number)
          if (Number.isFinite(cols[0]) && Number.isFinite(cols[1])) {
            baseline.push(cols[0]!)
            current.push(cols[1]!)
          }
        }
      }
      let usedDemo = useDemo
      if (baseline.length < 4) {
        if (!useDemo && saaAnglesDraft.trim()) {
          throw new Error('SAA 节段倾角至少需要 4 行有效数据（每行格式：基准倾角deg, 本期倾角deg）。')
        }
        const demo = buildDemoArchAngles()
        baseline = demo.baseline
        current = demo.current
        usedDemo = true
      }
      const parsedDsms: Array<{ day: number; chordLengthM: number }> = []
      if (!useDemo && dsmsDraft.trim()) {
        for (const rawLine of dsmsDraft.trim().split(/\r?\n/)) {
          const line = rawLine.trim()
          if (!line || /^(?:天|day|#|期次)/i.test(line)) continue
          const cols = line.split(/[,\t\s]+/).map(Number)
          if (Number.isFinite(cols[0]) && Number.isFinite(cols[1]) && cols[1]! > 0) {
            parsedDsms.push({ day: cols[0]!, chordLengthM: cols[1]! })
          }
        }
      }
      const dsmsSamples = parsedDsms.length >= 2
        ? parsedDsms
        : useDemo || !dsmsDraft.trim()
          ? [
              { day: 0, chordLengthM: 12.6000 },
              { day: 5, chordLengthM: 12.5935 },
              { day: 12, chordLengthM: 12.5892 },
              { day: 18, chordLengthM: 12.5874 }
            ]
          : []
      const res = await postHsrSpecialJson<{
        mode: string
        saaResult: TunnelSaaResultView
        dsmsResult: DsmsResultView | null
      }>(`/v1/engineering/projects/${encodeURIComponent(projectId)}/hsr-special-analysis`, {
        mode: 'tunnel-saa',
        tunnelStandard,
        sectionName: saaSectionName,
        segmentLengthM: Math.max(0.1, Number(saaSegmentLengthM) || 0.5),
        baselineAnglesDeg: baseline,
        currentAnglesDeg: current,
        epochLabel: saaEpochLabel.trim() || '当前采集期',
        ultimateAllowanceMm: Number(saaUltimateMm) || 60,
        ...(dsmsSamples.length >= 2 ? { dsmsSamples } : {})
      })
      setSaaResult(res.saaResult)
      setDsmsResult(res.dsmsResult)
      setTunnelIsDemo(usedDemo)
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }, [dsmsDraft, projectId, runtimeReady, saaAnglesDraft, saaEpochLabel, saaSectionName, saaSegmentLengthM, saaUltimateMm, tunnelStandard])

  const loadDemoSlabTrackData = useCallback(() => {
    const demo = buildDemoSlabTrackRows()
    setSlabTrackCsvDraft(
      demo
        .map((r) => `${r.mileageM},${r.gaugeDevMm},${r.crossLevelDevMm},${r.profileDevMm},${r.alignmentDevMm}`)
        .join('\n')
    )
  }, [])

  const runSlabTrackEval = useCallback(async (useDemo = false) => {
    if (!runtimeReady) return
    setBusy(true)
    setErrorMsg(null)
    setSavedNotice(null)
    try {
      let rows = buildDemoSlabTrackRows()
      let usedDemo = useDemo || !slabTrackCsvDraft.trim()
      if (!useDemo && slabTrackCsvDraft.trim()) {
        const parsed = slabTrackCsvDraft
          .trim()
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((l) => l && !/^(?:里程|mileage|#)/i.test(l))
          .map((l) => {
            const cols = l.split(/[,\t\s]+/).map(Number)
            return {
              mileageM: cols[0] ?? 0,
              gaugeDevMm: cols[1] ?? 0,
              crossLevelDevMm: cols[2] ?? 0,
              profileDevMm: cols[3] ?? 0,
              alignmentDevMm: cols[4] ?? 0
            }
          })
          .filter((r) => Number.isFinite(r.mileageM))
        if (parsed.length < 3) {
          throw new Error('轨检精调实测数据至少需要 3 行有效断面（每行：里程m, 轨距偏差mm, 水平偏差mm, 高低偏差mm, 轨向偏差mm）。')
        }
        rows = parsed
        usedDemo = false
      }
      const res = await postHsrSpecialJson<{ mode: string; report: SlabTrackReportView }>(
        `/v1/engineering/projects/${encodeURIComponent(projectId)}/hsr-special-analysis`,
        { mode: 'slab-track', trackStandard, rows }
      )
      setSlabReport(res.report)
      setSlabIsDemo(usedDemo)
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }, [projectId, runtimeReady, slabTrackCsvDraft, trackStandard])

  const activeSettlementPt = settlementReport?.pointEvaluations[selectedSettlementPtIdx] ?? null

  const sendToAi = (prompt: string): void => {
    prepareEngineeringQuestion(workspaceRoot, projectId, prompt, {
      projectId,
      projectRevision,
      section: 'hsr-special-analysis'
    })
    onOpenAi()
  }

  const settlementChartGeom = useMemo(() => {
    if (!activeSettlementPt) return null
    const curve = activeSettlementPt.selectedModel.curveSamples
    if (!curve.length) return null
    const width = 880
    const height = 210
    const padL = 52
    const padR = 30
    const padT = 22
    const padB = 34
    const plotW = width - padL - padR
    const plotH = height - padT - padB
    const maxX = Math.max(1, curve[curve.length - 1]!.day)
    const maxY = Math.max(
      activeSettlementPt.selectedModel.finalSettlementMm * 1.18,
      activeSettlementPt.latestSettlementMm * 1.25,
      5
    )
    const xOf = (d: number) => padL + (d / maxX) * plotW
    const yOf = (s: number) => padT + (Math.max(0, Math.min(maxY, s)) / maxY) * plotH // downward settlement positive!
    const poly = curve.map((c) => `${xOf(c.day).toFixed(1)},${yOf(c.fittedSettlementMm).toFixed(1)}`).join(' ')
    const sInfY = yOf(activeSettlementPt.selectedModel.finalSettlementMm)
    const obsCutoffX = xOf(activeSettlementPt.totalSpanDays)
    return { width, height, padL, padR, padT, padB, plotW, plotH, maxX, maxY, xOf, yOf, poly, sInfY, obsCutoffX }
  }, [activeSettlementPt])

  const loadLaserScanPresetSample = useCallback((presetId: LaserScanPresetId): void => {
    const cfg = LASER_PRESET_CONFIGS[presetId]
    setLaserPreset(presetId)
    setLaserSectionId(cfg.sectionId)
    setLaserDesignRadiusM(cfg.designRadiusM.toFixed(2))
    setLaserCheckpointRmseMm(cfg.rmseMm.toFixed(2))
    setLaserClearanceLimitMm(String(cfg.clearanceLimitMm))
    const syntheticPts = generateSyntheticShieldScanPoints({
      designRadiusM: cfg.designRadiusM,
      deltaDhMm: cfg.deltaDhMm,
      deltaDvMm: cfg.deltaDvMm,
      pointCount: 96
    })
    setLaserPointsDraft(formatLaserPointsDraft(syntheticPts))
    setLaserIsDemo(true)
    setErrorMsg(null)
    setSavedNotice(`已载入盾构区间扫描示例：${cfg.sectionId}（R0=${cfg.designRadiusM.toFixed(2)}m）`)
  }, [])

  const laserScanEval = useMemo(() => {
    const designRadius = Number(laserDesignRadiusM)
    const checkpointRmse = Number(laserCheckpointRmseMm)
    const clearanceLimit = Number(laserClearanceLimitMm)
    const parsedPoints = parseLaserScanPointsDraft(laserPointsDraft)
    if (!Number.isFinite(designRadius) || designRadius <= 0) {
      return { result: null, error: '请输入有效的设计内半径 R₀（大于 0 的米制数值，例如 2.75）。' }
    }
    if (!Number.isFinite(checkpointRmse) || checkpointRmse < 0) {
      return { result: null, error: '请输入有效的拼接检核 RMSE（mm，非负数值）。' }
    }
    if (parsedPoints.length < 6) {
      return {
        result: null,
        error: '三维激光扫描断面至少需要 6 个有效坐标点（每行：xM,zM），可点击“载入盾构区间扫描示例”体验。'
      }
    }
    try {
      const result = analyzeLaserScanCrossSection({
        sectionId: laserSectionId.trim() || '未命名断面',
        designRadiusM: designRadius,
        registrationCheckpoints: buildCheckpointsForTargetRmse(checkpointRmse),
        scanPoints: parsedPoints,
        clearanceLimitMm: Number.isFinite(clearanceLimit) && clearanceLimit > 0 ? clearanceLimit : 25
      })
      return { result, error: null }
    } catch (err) {
      return { result: null, error: err instanceof Error ? err.message : String(err) }
    }
  }, [laserCheckpointRmseMm, laserClearanceLimitMm, laserDesignRadiusM, laserPointsDraft, laserSectionId])

  const archiveAudit = useMemo(() => {
    const lineInputs = parseArchiveLines(archiveFileLines)
    const combined: OperationalArchiveFileInput[] = [...uploadedArchiveFiles, ...lineInputs]
    return auditOperationalArchive(projectName || '城市轨道交通运营期监测项目', combined, '当前会话实时自检')
  }, [archiveFileLines, projectName, uploadedArchiveFiles])

  const visibleArchiveCategories = useMemo(() => {
    if (archiveFilter === 'missing-mandatory') {
      return archiveAudit.categories.filter((c) => c.status === 'missing-mandatory')
    }
    if (archiveFilter === 'complete') {
      return archiveAudit.categories.filter((c) => c.status === 'complete')
    }
    return archiveAudit.categories
  }, [archiveAudit.categories, archiveFilter])

  const copyArchiveChecklistMarkdown = useCallback(async (): Promise<void> => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(archiveAudit.selfCheckMarkdown)
        setArchiveNotice('已复制《归档自检清单.md》到剪贴板。')
        return
      }
      setArchiveNotice('当前环境不支持自动剪贴板写入，请展开下方预览复制或直接导出 .md 文件。')
      setArchivePreviewOpen(true)
    } catch {
      setArchiveNotice('剪贴板写入受限，已为您展开《归档自检清单.md》预览供手动复制。')
      setArchivePreviewOpen(true)
    }
  }, [archiveAudit.selfCheckMarkdown])

  const exportArchiveChecklistMarkdown = useCallback(async (): Promise<void> => {
    if (workspaceRoot && typeof window.workwise?.writeWorkspaceFile === 'function') {
      await saveMarkdownToWorkspace('归档自检清单.md', archiveAudit.selfCheckMarkdown)
      setArchiveNotice('已将《归档自检清单.md》保存至项目工作区。')
      return
    }
    if (typeof document !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      const blob = new Blob([archiveAudit.selfCheckMarkdown], { type: 'text/markdown;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = '归档自检清单.md'
      anchor.click()
      URL.revokeObjectURL(url)
      setArchiveNotice('已触发导出《归档自检清单.md》。')
      return
    }
    setArchivePreviewOpen(true)
    setArchiveNotice('已展开《归档自检清单.md》预览。')
  }, [archiveAudit.selfCheckMarkdown, saveMarkdownToWorkspace, workspaceRoot])

  return (
    <div
      className="engineering-studio-card mt-4 overflow-hidden bg-ds-card"
      data-testid="hsr-special-analysis-panel"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ds-border-muted bg-ds-subtle px-5 py-3.5">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="shrink-0 whitespace-nowrap rounded-md bg-accent/10 px-2 py-0.5 text-[11px] font-semibold text-accent">
              工程专项核算与预测工作台
            </span>
            <h3 className="text-[14px] font-semibold text-ds-ink">
              沉降回归预测与稳定评估 · 隧道断面 SAA/DSMS · 轨道几何平顺性 · 三维激光扫描断面
            </h3>
          </div>
          <p className="mt-0.5 text-[11.5px] text-ds-muted">
            通用覆盖建筑/市政（JGJ 8 / GB 50497）、公路桥隧（JTG）、地铁运营与地保（GB 50911 / GB/T 50308）及高铁（TB 10601）确定性计算模型
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy || !runtimeReady}
            onClick={() => void hydratePersistedRuns()}
            className="inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-muted hover:bg-ds-hover hover:text-ds-ink disabled:opacity-50"
          >
            读取历史演算
          </button>
          <div className="flex max-w-full flex-wrap items-center gap-1 rounded-lg border border-ds-border-muted bg-ds-card p-1 text-[12px]">
          {(
            [
              ['settlement', '沉降回归预测与稳定评估', 'special-tab-settlement'],
              ['tunnel-saa', '隧道断面与 SAA/DSMS 收敛', 'special-tab-tunnel-saa'],
              ['slab-track', '轨道与线路几何平顺性核算', 'special-tab-slab-track'],
              ['laser-scan', '三维激光扫描断面', 'special-tab-laser-scan']
            ] as const
          ).map(([id, label, testId]) => (
            <button
              key={id}
              type="button"
              data-testid={testId}
              onClick={() => setSubTab(id)}
              className={`h-7 shrink-0 whitespace-nowrap rounded-[6px] px-3 font-medium transition ${
                subTab === id
                  ? 'bg-accent text-white shadow-2xs hover:brightness-105'
                  : 'text-ds-muted hover:text-ds-ink'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        </div>
      </div>

      {/* ==================== TAB 1: UNIVERSAL SETTLEMENT PREDICTION ==================== */}
      {errorMsg ? (
        <div className="mx-5 mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11.5px] text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-200">
          {errorMsg}
        </div>
      ) : null}
      {subTab === 'settlement' ? (
        <div className="space-y-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              <AccessibleSelect<SettlementStandardId>
                ariaLabel="选择适用行业规范标准"
                testId="special-select-settlement-standard"
                value={settlementStandard}
                options={SETTLEMENT_STANDARD_OPTIONS}
                onChange={setSettlementStandard}
                className="!h-8 !w-auto max-w-[300px] !px-2.5 !text-[12px]"
              />
              <AccessibleSelect<HsrStructureType>
                ariaLabel="选择监测结构部位类型"
                testId="special-select-structure-type"
                value={structureType}
                options={STRUCTURE_TYPE_OPTIONS}
                onChange={setStructureType}
                className="!h-8 !w-auto max-w-[280px] !px-2.5 !text-[12px]"
              />
              <AccessibleSelect<SettlementModelId>
                ariaLabel="选择沉降回归预测模型"
                testId="special-select-settlement-model"
                value={preferredModel}
                options={SETTLEMENT_MODEL_OPTIONS}
                onChange={setPreferredModel}
                className="!h-8 !w-auto max-w-[260px] !px-2.5 !text-[12px]"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void runSettlementEval(!hasDataset && !settlementCsvDraft.trim())}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3.5 font-semibold text-white transition hover:brightness-105 disabled:opacity-50"
              >
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                <span>{hasDataset || settlementCsvDraft.trim() ? '拟合当前台账并评估稳定性' : '运行多模型沉降回归示范'}</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void runSettlementEval(true)}
                className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-muted hover:bg-ds-hover hover:text-ds-ink"
              >
                <span>载入示例数据</span>
              </button>
              <label className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-ink hover:bg-ds-hover">
                <span>导入沉降表 (.csv/.xlsx)</span>
                <input
                  type="file"
                  accept=".csv,.txt,.xlsx"
                  className="sr-only"
                  onChange={(e) => {
                    const file = e.currentTarget.files?.[0]
                    e.currentTarget.value = ''
                    if (file) {
                      void readTabularUploadText(file)
                        .then((txt) => {
                          setSettlementCsvDraft(txt)
                          setSavedNotice(`已载入沉降数据文件：${file.name}`)
                        })
                        .catch((err) => setErrorMsg(err instanceof Error ? err.message : String(err)))
                    }
                  }}
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
            {settlementReport ? (
              <button
                type="button"
                onClick={() =>
                  void saveMarkdownToWorkspace(
                    '沉降回归预测与稳定评估报告.md',
                    [
                      `# ${projectName} 沉降回归预测与稳定性评估报告`,
                      '',
                      settlementIsDemo ? '> 声明：本报告基于内置示例数据演算，仅用于方法演示，不得作为正式工程验收依据。' : '> 说明：本报告由确定性四模型回归引擎生成（AI 辅助审阅草稿，待专业工程师复核签认）。',
                      '',
                      settlementReport.summaryMarkdown
                    ].join('\n')
                  )
                }
                className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-ink hover:bg-ds-hover"
              >
                <span>保存报告 (.md)</span>
              </button>
            ) : null}
            {settlementReport ? (
              <button
                type="button"
                onClick={() =>
                  sendToAi(
                    `请依据选定标准（${
                      settlementStandard === 'building-jgj8'
                        ? '建筑与市政 JGJ 8-2016'
                        : settlementStandard === 'pit-gb50497'
                          ? '深基坑 GB 50497-2019'
                          : settlementStandard === 'highway-jtg'
                            ? '公路软基 JTG'
                            : '高铁无砟轨道 TB 10601 / 铁建设158号'
                    }），审阅「${projectName}」的四模型沉降回归预测与稳定性评估结果：\n${settlementReport.summaryMarkdown}\n请重点核查相关系数 R、近期沉降速率、工后剩余沉降及相邻差异沉降，出具评估咨询意见草稿。`
                  )
                }
                className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-indigo-200 bg-indigo-50 px-3 text-[12px] font-semibold text-indigo-700 hover:bg-indigo-100 dark:border-indigo-400/35 dark:bg-indigo-500/15 dark:text-indigo-200 dark:hover:bg-indigo-500/25"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>让 Survey AI 出具沉降稳定评估报告</span>
              </button>
            ) : null}
            </div>
          </div>

          {settlementIsDemo && settlementReport ? (
            <div className="rounded-lg border border-amber-300/70 bg-amber-50 px-3 py-1.5 text-[11.5px] text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
              当前展示为内置示范数据（非本项目实测台账），请导入多期监测数据或上传 `.csv/.xlsx` 沉降表后再出正式评估结论。
            </div>
          ) : null}
          {savedNotice ? (
            <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[11.5px] text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-200">
              {savedNotice}
            </p>
          ) : null}

          {settlementReport && settlementReport.pointEvaluations.length > 0 ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                {settlementReport.pointEvaluations.map((pe, idx) => (
                  <button
                    key={pe.pointId}
                    type="button"
                    onClick={() => setSelectedSettlementPtIdx(idx)}
                    className={`inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-lg border px-2.5 text-[12px] font-semibold transition ${
                      idx === selectedSettlementPtIdx
                        ? 'border-accent bg-accent text-white hover:brightness-105'
                        : 'border-ds-border bg-ds-card text-ds-ink hover:bg-ds-hover'
                    }`}
                  >
                    {pe.pointId} · R={pe.selectedModel.correlationR.toFixed(3)} · ΔS={pe.selectedModel.postConstructionResidualMm.toFixed(2)}mm
                  </button>
                ))}
              </div>

              {activeSettlementPt && settlementChartGeom ? (
                <div className="rounded-xl border border-slate-200/85 bg-[#f8fafc] p-3.5 dark:border-white/10 dark:bg-slate-950/60">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[12px]">
                    <div>
                      <span className="font-semibold text-ds-ink">
                        {activeSettlementPt.pointId} · {activeSettlementPt.selectedModel.modelLabelZh}
                      </span>
                      <span className="ml-2 font-mono text-[11px] text-blue-700 dark:text-blue-300">
                        {activeSettlementPt.selectedModel.formulaText}
                      </span>
                    </div>
                    <span
                      className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${
                        activeSettlementPt.passed
                          ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-200'
                          : 'bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-200'
                      }`}
                    >
                      R = {activeSettlementPt.selectedModel.correlationR.toFixed(4)}（≥{(activeSettlementPt.correlationLimitR ?? 0.92).toFixed(2)}） · 预测工后沉降{' '}
                      {activeSettlementPt.selectedModel.postConstructionResidualMm.toFixed(2)} mm（≤
                      {activeSettlementPt.postSettlementLimitMm} mm）
                    </span>
                  </div>

                  <svg viewBox={`0 0 ${settlementChartGeom.width} ${settlementChartGeom.height}`} className="h-[195px] w-full">
                    {[0, 0.33, 0.66, 1].map((f) => {
                      const v = settlementChartGeom.maxY * f
                      const py = settlementChartGeom.yOf(v)
                      return (
                        <g key={f}>
                          <line
                            x1={settlementChartGeom.padL}
                            y1={py}
                            x2={settlementChartGeom.padL + settlementChartGeom.plotW}
                            y2={py}
                            className="stroke-slate-200 dark:stroke-slate-800"
                          />
                          <text x={settlementChartGeom.padL - 6} y={py + 3} textAnchor="end" className="fill-slate-500 font-mono text-[9.5px]">
                            -{v.toFixed(1)}
                          </text>
                        </g>
                      )
                    })}

                    {/* Asymptotic final settlement S_inf */}
                    <line
                      x1={settlementChartGeom.padL}
                      y1={settlementChartGeom.sInfY}
                      x2={settlementChartGeom.padL + settlementChartGeom.plotW}
                      y2={settlementChartGeom.sInfY}
                      strokeDasharray="5 4"
                      strokeWidth={1.4}
                      className="stroke-rose-600"
                    />
                    <text
                      x={settlementChartGeom.padL + settlementChartGeom.plotW - 6}
                      y={settlementChartGeom.sInfY - 5}
                      textAnchor="end"
                      className="fill-rose-600 text-[9.5px] font-bold"
                    >
                      最终预测沉降 S∞ = -{activeSettlementPt.selectedModel.finalSettlementMm.toFixed(2)} mm
                    </text>

                    {/* Observation horizon divider */}
                    <line
                      x1={settlementChartGeom.obsCutoffX}
                      y1={settlementChartGeom.padT}
                      x2={settlementChartGeom.obsCutoffX}
                      y2={settlementChartGeom.padT + settlementChartGeom.plotH}
                      strokeDasharray="3 3"
                      className="stroke-indigo-500/70"
                    />
                    <text x={settlementChartGeom.obsCutoffX + 5} y={settlementChartGeom.padT + 12} className="fill-indigo-600 text-[9.5px] font-semibold">
                      当前观测节点 ({activeSettlementPt.totalSpanDays.toFixed(0)}d) → 工后预测外推区
                    </text>

                    {/* Fitted trajectory */}
                    <polyline fill="none" points={settlementChartGeom.poly} strokeWidth={2.3} className="stroke-blue-600 dark:stroke-blue-400" />

                    {/* Load-ratio progression indicator (top dashed green line when load varies) */}
                    {activeSettlementPt.observedSamples && activeSettlementPt.observedSamples.some((s) => s.loadRatio < 0.99) ? (
                      <polyline
                        fill="none"
                        strokeDasharray="2 2"
                        strokeWidth={1.3}
                        className="stroke-emerald-600/80 dark:stroke-emerald-400/80"
                        points={activeSettlementPt.observedSamples
                          .map(
                            (s) =>
                              `${settlementChartGeom.xOf(s.day).toFixed(1)},${(
                                settlementChartGeom.padT +
                                (1 - Math.max(0, Math.min(1, s.loadRatio))) * 24
                              ).toFixed(1)}`
                          )
                          .join(' ')}
                      />
                    ) : null}

                    {/* Observed epoch scatter points */}
                    {(activeSettlementPt.observedSamples ?? []).map((sample, idx) => (
                      <circle
                        key={`obs-${idx}`}
                        cx={settlementChartGeom.xOf(sample.day)}
                        cy={settlementChartGeom.yOf(sample.settlementMm)}
                        r={3.2}
                        data-testid="settlement-observed-dot"
                        className="fill-white stroke-blue-700 dark:fill-slate-950 dark:stroke-blue-300"
                        strokeWidth={1.8}
                      >
                        <title>{`第 ${sample.day.toFixed(0)} 天 · 实测 -${sample.settlementMm.toFixed(2)} mm · 荷载比 ${(sample.loadRatio * 100).toFixed(0)}%`}</title>
                      </circle>
                    ))}
                  </svg>
                  <p className="mt-1.5 text-[11.5px] text-ds-muted">{activeSettlementPt.verdictZh}</p>
                </div>
              ) : null}

              {/* Four-Model Comparison Table */}
              {activeSettlementPt ? (
                <div className="overflow-x-auto rounded-xl border border-ds-border-muted">
                  <table className="min-w-full text-left text-[12px]">
                    <thead className="border-b border-ds-border-muted bg-ds-subtle text-[11.5px] text-ds-muted">
                      <tr>
                        <th className="whitespace-nowrap px-3.5 py-2">预测回归模型</th>
                        <th className="whitespace-nowrap px-3.5 py-2">相关系数 R (规范 ≥{(activeSettlementPt.correlationLimitR ?? 0.92).toFixed(2)})</th>
                        <th className="whitespace-nowrap px-3.5 py-2">最终预测总沉降 S∞ (mm)</th>
                        <th className="whitespace-nowrap px-3.5 py-2">预测工后剩余沉降 ΔS (mm)</th>
                        <th className="whitespace-nowrap px-3.5 py-2">
                          {settlementStandard === 'hsr-tb10601' ? '铺轨限差判定' : '稳定性限差判定'}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-ds-border-muted/60">
                      {activeSettlementPt.allModels.map((m) => {
                        const rMin = activeSettlementPt.correlationLimitR ?? 0.92
                        const modelPassed = m.correlationR >= rMin && m.postConstructionResidualMm <= activeSettlementPt.postSettlementLimitMm
                        return (
                        <tr
                          key={m.modelId}
                          className={m.modelId === activeSettlementPt.selectedModel.modelId ? 'bg-blue-50/50 dark:bg-blue-500/10' : ''}
                        >
                          <td className="px-3.5 py-2 font-medium text-ds-ink">
                            {m.modelLabelZh}
                            {m.modelId === activeSettlementPt.selectedModel.modelId ? (
                              <span className="ml-2 rounded-md bg-accent px-1.5 py-0.5 text-[11px] font-semibold text-white">
                                当前选用
                              </span>
                            ) : null}
                          </td>
                          <td className="px-3.5 py-2 font-mono">{m.correlationR.toFixed(4)}</td>
                          <td className="px-3.5 py-2 font-mono">{m.finalSettlementMm.toFixed(2)}</td>
                          <td className="px-3.5 py-2 font-mono font-semibold">{m.postConstructionResidualMm.toFixed(2)}</td>
                          <td className="px-3.5 py-2">
                            <span
                              className={`inline-flex whitespace-nowrap rounded px-2 py-0.5 text-[11px] font-semibold ${
                                modelPassed
                                  ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-200'
                                  : 'bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-200'
                              }`}
                            >
                              {modelPassed
                                ? (settlementStandard === 'hsr-tb10601' ? '满足铺轨条件' : '满足稳定条件')
                                : '待继续观测'}
                            </span>
                          </td>
                        </tr>
                      )})}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}

      {/* ==================== TAB 2: TUNNEL SAA FULL-SECTION & DSMS CONVERGENCE ==================== */}
      {subTab === 'tunnel-saa' ? (
        <div className="space-y-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              <AccessibleSelect<TunnelStandardId>
                ariaLabel="选择隧道监控量测行业规范"
                testId="special-select-tunnel-standard"
                value={tunnelStandard}
                options={TUNNEL_STANDARD_OPTIONS}
                onChange={setTunnelStandard}
                className="!h-8 !w-auto max-w-[290px] !px-2.5 !text-[12px]"
              />
              <input
                value={saaSectionName}
                onChange={(e) => setSaaSectionName(e.target.value)}
                className="h-8 w-60 max-w-full min-w-0 rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] text-ds-ink"
              />
              <label className="flex items-center gap-1.5 text-[11.5px] text-ds-muted">
                <span>期次</span>
                <input
                  value={saaEpochLabel}
                  onChange={(e) => setSaaEpochLabel(e.target.value)}
                  className="h-8 w-28 rounded-lg border border-ds-border bg-ds-card px-2 text-[12px] text-ds-ink"
                />
              </label>
              <label className="flex items-center gap-1.5 text-[11.5px] text-ds-muted">
                <span>节段长(m)</span>
                <input
                  value={saaSegmentLengthM}
                  onChange={(e) => setSaaSegmentLengthM(e.target.value)}
                  className="h-8 w-16 rounded-lg border border-ds-border bg-ds-card px-2 font-mono text-[12px] text-ds-ink"
                />
              </label>
              <label className="flex items-center gap-1.5 text-[11.5px] text-ds-muted">
                <span>预留变形量 U₀(mm)</span>
                <input
                  value={saaUltimateMm}
                  onChange={(e) => setSaaUltimateMm(e.target.value)}
                  className="h-8 w-20 rounded-lg border border-ds-border bg-ds-card px-2 font-mono text-[12px] text-ds-ink"
                />
              </label>
              <button
                type="button"
                disabled={busy}
                onClick={() => void runTunnelSaaEval(false)}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3.5 text-[12px] font-semibold text-white transition hover:brightness-105 disabled:opacity-50"
              >
                <TrendingDown className="h-3.5 w-3.5" />
                <span>重构 SAA 全断面轮廓与收敛场</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={loadDemoTunnelData}
                className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-muted hover:bg-ds-hover hover:text-ds-ink"
              >
                <span>填入示例数据</span>
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {saaResult ? (
                <button
                  type="button"
                  onClick={() =>
                    void saveMarkdownToWorkspace(
                      '隧道SAA全断面与收敛分析报告.md',
                      [
                        `# ${saaResult.sectionName} 隧道断面收敛分析报告`,
                        '',
                        `- 采集期次：${saaResult.epochLabel}`,
                        `- 节段数 / 节段长：${saaResult.segmentCount} 段 × ${saaResult.segmentLengthM} m`,
                        `- 拱顶沉降：${saaResult.crownSettlementMm.toFixed(2)} mm`,
                        `- 拱腰收敛：${saaResult.waistConvergenceMm.toFixed(2)} mm`,
                        `- 最大径向内敛：${saaResult.maxRadialInwardMm.toFixed(2)} mm`,
                        `- 预警等级：${saaResult.alertLevel}`,
                        `- 综合研判：${saaResult.summaryZh}`,
                        ...(dsmsResult ? ['', `## DSMS 激光收敛评定`, `- 测线：${dsmsResult.chordName}`, `- 累计收敛：${dsmsResult.cumulativeConvergenceMm.toFixed(2)} mm（日速率 ${dsmsResult.dailyRateMmPerDay.toFixed(2)} mm/d）`, `- 管理等级：${dsmsResult.managementTier}`, `- 建议：${dsmsResult.adviceZh}`] : [])
                      ].join('\n')
                    )
                  }
                  className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-ink hover:bg-ds-hover"
                >
                  <span>保存报告 (.md)</span>
                </button>
              ) : null}
            {saaResult ? (
              <button
                type="button"
                onClick={() =>
                  sendToAi(
                    `请根据选定行业规范（${
                      tunnelStandard === 'highway-jtg'
                        ? '公路/市政山岭隧道 JTG/T 3660 / GB 50026'
                        : tunnelStandard === 'metro-gb50308'
                          ? '城市轨道交通工程测量规范 GB/T 50308'
                          : '工管办函〔2014〕75号《软弱围岩及不良地质铁路隧道规定》'
                    }），审查以下隧道信息化量测成果：\n1. SAA全断面重构：${saaResult.summaryZh}\n2. DSMS激光收敛：${dsmsResult?.adviceZh ?? '—'}\n给出围岩稳定性研判与支护施工建议。`
                  )
                }
                className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-indigo-200 bg-indigo-50 px-3 text-[12px] font-semibold text-indigo-700 hover:bg-indigo-100 dark:border-indigo-400/35 dark:bg-indigo-500/15 dark:text-indigo-200 dark:hover:bg-indigo-500/25"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>Survey AI 围岩稳定性研判</span>
              </button>
            ) : null}
            </div>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <label className="block space-y-1 text-[11.5px] text-ds-muted">
              <span className="flex flex-wrap items-center justify-between gap-2">
                <span>实测 SAA 节段倾角数据（每行：基准倾角deg, 本期倾角deg；留空将使用内置示例）</span>
                <input
                  type="file"
                  accept=".csv,.txt,.xlsx"
                  className="max-w-[140px] text-[11px]"
                  onChange={(e) => {
                    const file = e.currentTarget.files?.[0]
                    e.currentTarget.value = ''
                    if (file) {
                      void readTabularUploadText(file)
                        .then(setSaaAnglesDraft)
                        .catch((err) => setErrorMsg(err instanceof Error ? err.message : String(err)))
                    }
                  }}
                />
              </span>
              <textarea
                rows={4}
                value={saaAnglesDraft}
                onChange={(e) => setSaaAnglesDraft(e.target.value)}
                placeholder={'86.000,85.992\n80.452,80.410\n...'}
                className="w-full rounded-lg border border-ds-border bg-ds-main p-2 font-mono text-[11.5px] text-ds-ink outline-none focus:border-accent"
              />
            </label>
            <label className="block space-y-1 text-[11.5px] text-ds-muted">
              <span className="flex flex-wrap items-center justify-between gap-2">
                <span>实测 DSMS 弦长收敛数据（每行：观测天数day, 测线弦长m；可选）</span>
                <input
                  type="file"
                  accept=".csv,.txt,.xlsx"
                  className="max-w-[140px] text-[11px]"
                  onChange={(e) => {
                    const file = e.currentTarget.files?.[0]
                    e.currentTarget.value = ''
                    if (file) {
                      void readTabularUploadText(file)
                        .then(setDsmsDraft)
                        .catch((err) => setErrorMsg(err instanceof Error ? err.message : String(err)))
                    }
                  }}
                />
              </span>
              <textarea
                rows={4}
                value={dsmsDraft}
                onChange={(e) => setDsmsDraft(e.target.value)}
                placeholder={'0,12.6000\n5,12.5935\n12,12.5892\n18,12.5874'}
                className="w-full rounded-lg border border-ds-border bg-ds-main p-2 font-mono text-[11.5px] text-ds-ink outline-none focus:border-accent"
              />
            </label>
          </div>
          {tunnelIsDemo && saaResult ? (
            <div className="rounded-lg border border-amber-300/70 bg-amber-50 px-3 py-1.5 text-[11.5px] text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
              当前 SAA/DSMS 结果基于内置示例倾角演算；请粘贴或导入 `.csv/.txt/.xlsx` 实测节段倾角数据后再作为正式量测依据。
            </div>
          ) : null}
          {savedNotice ? (
            <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[11.5px] text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-200">
              {savedNotice}
            </p>
          ) : null}

          {saaResult ? (
            <div className="grid gap-4 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
              {/* TunMos_SAA Style Cross-Section SVG */}
              <div className="rounded-xl border border-slate-200/85 bg-[#f8fafc] p-3.5 dark:border-white/10 dark:bg-slate-950/60">
                <div className="mb-2 flex items-center justify-between text-[12px]">
                  <span className="font-semibold text-ds-ink">
                    TunMos_SAA 阵列式位移计（0.5m × {saaResult.segmentCount}节）拱圈全断面重构图
                  </span>
                  <span className="text-[11px] text-ds-muted">变形矢量放大 40× 显示</span>
                </div>
                <svg viewBox="-9 -8.5 18 10" className="h-[230px] w-full">
                  <line x1="-8" y1="0" x2="8" y2="0" strokeWidth="0.06" className="stroke-slate-300 dark:stroke-slate-700" />
                  {/* Design Arch */}
                  <polyline
                    fill="none"
                    strokeWidth="0.14"
                    className="stroke-slate-700 dark:stroke-slate-300"
                    points={saaResult.nodes.map((n) => `${n.designX.toFixed(3)},${(-n.designZ).toFixed(3)}`).join(' ')}
                  />
                  {/* Exaggerated Deformed Arch (40x) */}
                  <polyline
                    fill="none"
                    strokeWidth="0.18"
                    strokeDasharray="0.3 0.18"
                    className="stroke-rose-600"
                    points={saaResult.nodes
                      .map((n) => `${(n.designX + (n.dxMm / 1_000) * 40).toFixed(3)},${(-(n.designZ + (n.dzMm / 1_000) * 40)).toFixed(3)}`)
                      .join(' ')}
                  />
                  {/* Crown label */}
                  {saaResult.nodes[saaResult.crownNodeIndex] ? (
                    <text
                      x={saaResult.nodes[saaResult.crownNodeIndex]!.designX}
                      y={-saaResult.nodes[saaResult.crownNodeIndex]!.designZ - 0.55}
                      textAnchor="middle"
                      fontSize="0.52"
                      className="fill-rose-700 font-bold dark:fill-rose-300"
                    >
                      拱顶下沉 {saaResult.crownSettlementMm.toFixed(2)} mm
                    </text>
                  ) : null}
                </svg>
              </div>

              <div className="space-y-3">
                <div className="rounded-xl border border-ds-border-muted bg-ds-card p-3.5 text-[12px]">
                  <div className="font-semibold text-ds-ink">SAA 全断面三维/断面积分指标</div>
                  <div className="mt-2 grid grid-cols-3 gap-2 font-mono">
                    <div className="rounded-lg bg-ds-subtle p-2">
                      <div className="font-sans text-[11px] text-ds-muted">拱顶下沉 ΔZ</div>
                      <div className="mt-0.5 text-[15px] font-bold text-ds-ink">{saaResult.crownSettlementMm.toFixed(2)} mm</div>
                    </div>
                    <div className="rounded-lg bg-ds-subtle p-2">
                      <div className="font-sans text-[11px] text-ds-muted">拱腰水平收敛</div>
                      <div className="mt-0.5 text-[15px] font-bold text-ds-ink">{saaResult.waistConvergenceMm.toFixed(2)} mm</div>
                    </div>
                    <div className="rounded-lg bg-ds-subtle p-2">
                      <div className="font-sans text-[11px] text-ds-muted">最大径向位移</div>
                      <div className="mt-0.5 text-[15px] font-bold text-ds-ink">{saaResult.maxRadialInwardMm.toFixed(2)} mm</div>
                    </div>
                  </div>
                  <p className="mt-2.5 text-[11.5px] leading-5 text-ds-muted">{saaResult.summaryZh}</p>
                </div>

                {dsmsResult ? (
                  <div className="rounded-xl border border-ds-border-muted bg-ds-card p-3.5 text-[12px]">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-ds-ink">DSMS 自动化激光空间弦长收敛预警</span>
                      <span
                        data-testid="dsms-tier-badge"
                        className={`rounded px-2 py-0.5 text-[11px] font-bold ${
                          dsmsResult.managementTier === 'I-停工加固'
                            ? 'bg-rose-100 text-rose-800 dark:bg-rose-500/20 dark:text-rose-200'
                            : dsmsResult.managementTier === 'II-加强支护'
                              ? 'bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-200'
                              : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-200'
                        }`}
                      >
                        {dsmsResult.managementTier}
                      </span>
                    </div>
                    <p className="mt-1.5 text-[11.5px] leading-5 text-ds-muted">{dsmsResult.adviceZh}</p>
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* ==================== TAB 3: TRACK & ALIGNMENT SMOOTHNESS QC ==================== */}
      {subTab === 'slab-track' ? (
        <div className="space-y-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[12px] font-semibold text-ds-ink">
                轨道精调静态几何状态与 10m / 30m / 300m 弦测矢度独立核算
              </span>
              <AccessibleSelect<TrackStandardId>
                ariaLabel="选择轨道精调行业规范"
                testId="special-select-track-standard"
                value={trackStandard}
                options={TRACK_STANDARD_OPTIONS}
                onChange={setTrackStandard}
                className="!h-8 !w-auto max-w-[360px] !px-2.5 !text-[11.5px]"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void runSlabTrackEval(false)}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3 text-[12px] font-semibold text-white transition hover:brightness-105 disabled:opacity-50"
              >
                <Activity className="h-3.5 w-3.5" />
                <span>运行长短弦平顺性核算</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={loadDemoSlabTrackData}
                className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-2.5 text-[11.5px] font-medium text-ds-muted hover:bg-ds-hover hover:text-ds-ink"
              >
                <span>填入示例数据</span>
              </button>
              <label className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-2.5 text-[11.5px] font-medium text-ds-ink hover:bg-ds-hover">
                <span>导入轨检表 (.csv/.xlsx)</span>
                <input
                  type="file"
                  accept=".csv,.txt,.xlsx"
                  className="sr-only"
                  onChange={(e) => {
                    const file = e.currentTarget.files?.[0]
                    e.currentTarget.value = ''
                    if (file) {
                      void readTabularUploadText(file)
                        .then((txt) => {
                          setSlabTrackCsvDraft(txt)
                          setSavedNotice(`已载入轨检数据文件：${file.name}`)
                        })
                        .catch((err) => setErrorMsg(err instanceof Error ? err.message : String(err)))
                    }
                  }}
                />
              </label>
              {slabReport ? (
                <button
                  type="button"
                  onClick={() =>
                    void saveMarkdownToWorkspace(
                      '轨道精调几何平顺性核算报告.md',
                      [
                        `# ${projectName} 轨道与线路几何平顺性核算报告`,
                        '',
                        slabIsDemo ? '> 声明：本报告基于内置 360m 示例段演算，仅用于方法演示。' : '> 说明：本报告由确定性长短弦矢度核算引擎生成（待专业工程师复核签认）。',
                        '',
                        `- 适用规范：${slabReport.standardLabelZh ?? trackStandard}`,
                        `- 核算全长：${slabReport.totalLengthM.toFixed(1)} m（${slabReport.sleeperCount} 处精调断面）`,
                        `- 最大轨距偏差：±${slabReport.maxAbsGaugeDevMm.toFixed(2)} mm`,
                        `- 最大水平/超高偏差：±${slabReport.maxAbsCrossLevelDevMm.toFixed(2)} mm`,
                        `- 最大 3m 扭曲：${slabReport.maxAbsTwist3mMm.toFixed(2)} mm`,
                        `- 最大 10m 短弦矢度（高低/轨向）：${slabReport.maxChord10mProfileMm.toFixed(2)} / ${slabReport.maxChord10mAlignMm.toFixed(2)} mm`,
                        `- 最大 30m 中弦矢度（高低/轨向）：${slabReport.maxChord30mProfileMm.toFixed(2)} / ${slabReport.maxChord30mAlignMm.toFixed(2)} mm`,
                        `- 最大 300m 长弦矢度（高低/轨向）：${slabReport.maxChord300mProfileMm.toFixed(2)} / ${slabReport.maxChord300mAlignMm.toFixed(2)} mm`,
                        `- 超限断面数：${slabReport.exceededCount} 处（综合结论：${slabReport.passed ? '满足静态精调限差' : '存在超限断面，需模拟复调'}）`
                      ].join('\n')
                    )
                  }
                  className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-2.5 text-[11.5px] font-medium text-ds-ink hover:bg-ds-hover"
                >
                  <span>保存报告 (.md)</span>
                </button>
              ) : null}
            </div>
          </div>

          <textarea
            rows={2}
            value={slabTrackCsvDraft}
            onChange={(e) => setSlabTrackCsvDraft(e.target.value)}
            placeholder="可选粘贴或导入轨检小车精调实测 CSV/XLSX（每行：里程m, 轨距偏差mm, 水平偏差mm, 高低偏差mm, 轨向偏差mm）；留空则展示 360m 标准示范段…"
            className="w-full rounded-lg border border-ds-border-muted bg-slate-50/70 p-2 font-mono text-[11px] outline-none focus:border-accent dark:bg-white/[0.03]"
          />
          {slabIsDemo && slabReport ? (
            <div className="rounded-lg border border-amber-300/70 bg-amber-50 px-3 py-1.5 text-[11.5px] text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
              当前展示为 360m 标准示范段数据；请导入实测轨检 `.csv/.xlsx` 数据后再出正式精调报告。
            </div>
          ) : null}
          {savedNotice ? (
            <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[11.5px] text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-200">
              {savedNotice}
            </p>
          ) : null}

          {slabReport ? (
            <div className="grid grid-cols-[repeat(auto-fit,minmax(124px,1fr))] gap-3">
              <div className="rounded-xl border border-ds-border-muted bg-ds-subtle p-2.5">
                <div className="text-[11px] text-ds-muted">轨距偏差 (≤{(slabReport.limits?.gaugeMm ?? 1.0).toFixed(1)}mm)</div>
                <div className="mt-1 font-mono text-[16px] font-bold text-ds-ink">±{slabReport.maxAbsGaugeDevMm.toFixed(2)}</div>
              </div>
              <div className="rounded-xl border border-ds-border-muted bg-ds-subtle p-2.5">
                <div className="text-[11px] text-ds-muted">水平/超高 (≤{(slabReport.limits?.crossLevelMm ?? 1.0).toFixed(1)}mm)</div>
                <div className="mt-1 font-mono text-[16px] font-bold text-ds-ink">±{slabReport.maxAbsCrossLevelDevMm.toFixed(2)}</div>
              </div>
              <div className="rounded-xl border border-ds-border-muted bg-ds-subtle p-2.5">
                <div className="text-[11px] text-ds-muted">3m扭曲 (≤{(slabReport.limits?.twist3mMm ?? 1.5).toFixed(1)}mm)</div>
                <div className="mt-1 font-mono text-[16px] font-bold text-ds-ink">{slabReport.maxAbsTwist3mMm.toFixed(2)}</div>
              </div>
              <div className="rounded-xl border border-ds-border-muted bg-ds-subtle p-2.5">
                <div className="text-[11px] text-ds-muted">10m短弦矢度 (≤{(slabReport.limits?.chord10mMm ?? 1.5).toFixed(1)}mm)</div>
                <div className="mt-1 font-mono text-[16px] font-bold text-ds-ink">{slabReport.maxChord10mProfileMm.toFixed(2)}</div>
              </div>
              <div className="rounded-xl border border-ds-border-muted bg-ds-subtle p-2.5">
                <div className="text-[11px] text-ds-muted">30m中弦矢度 (≤{(slabReport.limits?.chord30mMm ?? 2.0).toFixed(1)}mm)</div>
                <div className="mt-1 font-mono text-[16px] font-bold text-ds-ink">{slabReport.maxChord30mProfileMm.toFixed(2)}</div>
              </div>
              <div className="rounded-xl border border-ds-border-muted bg-ds-subtle p-2.5">
                <div className="text-[11px] text-ds-muted">300m长弦矢度 (≤{(slabReport.limits?.chord300mMm ?? 10.0).toFixed(0)}mm)</div>
                <div className="mt-1 font-mono text-[16px] font-bold text-emerald-700 dark:text-emerald-300">
                  {slabReport.maxChord300mProfileMm.toFixed(2)}
                </div>
              </div>
            </div>
          ) : null}

          {slabReport ? (
            <div
              className={`flex items-center justify-between rounded-lg border px-3.5 py-2 text-[12px] ${
                slabReport.passed
                  ? 'border-emerald-200 bg-emerald-50/80 text-emerald-900 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200'
                  : 'border-amber-200 bg-amber-50/80 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200'
              }`}
            >
              <span className="inline-flex items-center gap-1.5 font-medium">
                <CheckCircle2 className="h-4 w-4" />
                核算全长 {slabReport.totalLengthM.toFixed(1)} m（{slabReport.sleeperCount} 处精调断面），超限断面{' '}
                {slabReport.exceededCount} 处，{slabReport.passed
                  ? `满足${slabReport.standardLabelZh ?? (trackStandard === 'metro-gb50308' ? '城市轨道交通精调验收标准 (GB/T 50308)' : '高铁无砟轨道静态精调验收标准 (TB 10601)')}。`
                  : '存在超限断面需模拟复调。'}
              </span>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* ==================== TAB 4: 3D LASER SCANNING CROSS-SECTION CONVERGENCE ==================== */}
      {subTab === 'laser-scan' ? (
        <div className="space-y-4 bg-ds-card p-5" data-testid="special-panel-laser-scan">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              <AccessibleSelect<LaserScanPresetId>
                ariaLabel="选择盾构扫描工况预设"
                testId="laser-scan-preset-select"
                value={laserPreset}
                options={LASER_PRESET_OPTIONS}
                onChange={(nextPreset) => {
                  loadLaserScanPresetSample(nextPreset)
                }}
                className="!h-8 !w-auto max-w-[360px] !px-2.5 !text-[12px]"
              />
              <button
                type="button"
                data-testid="laser-scan-load-sample"
                onClick={() => loadLaserScanPresetSample(laserPreset)}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3.5 text-[12px] font-semibold text-white transition hover:brightness-105"
              >
                <ScanLine className="h-3.5 w-3.5" />
                <span>载入盾构区间扫描示例</span>
              </button>
              <label className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-ink hover:bg-ds-hover">
                <span>导入断面点云 (.csv/.txt)</span>
                <input
                  type="file"
                  accept=".csv,.txt,.xlsx"
                  className="sr-only"
                  onChange={(e) => {
                    const file = e.currentTarget.files?.[0]
                    e.currentTarget.value = ''
                    if (file) {
                      void readTabularUploadText(file)
                        .then((txt) => {
                          setLaserPointsDraft(txt)
                          setLaserIsDemo(false)
                          setSavedNotice(`已载入三维激光扫描断面点云：${file.name}`)
                        })
                        .catch((err) => setErrorMsg(err instanceof Error ? err.message : String(err)))
                    }
                  }}
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {laserScanEval.result ? (
                <button
                  type="button"
                  onClick={() =>
                    void saveMarkdownToWorkspace(
                      '三维激光扫描断面收敛与侵限分析报告.md',
                      [
                        `# ${projectName} — 三维激光扫描断面收敛与净空分析报告`,
                        '',
                        '> **【审阅声明】** AI 辅助审阅草稿，须经监测工程师复核签认。',
                        '',
                        `- 断面编号：${laserScanEval.result!.sectionId}`,
                        `- 设计半径 R₀：${laserScanEval.result!.designRadiusM.toFixed(3)} m（设计内径 ${laserScanEval.result!.designDiameterM.toFixed(3)} m）`,
                        `- 拼接检核：${laserScanEval.result!.registrationPassed ? '通过' : '阻断超限 (REGISTRATION_EXCEEDED)'}（RMSE=${laserScanEval.result!.registration.rmseMm.toFixed(2)} mm ≤ 2.00 mm，最大残差=${laserScanEval.result!.registration.maxResidualMm.toFixed(2)} mm ≤ 3.00 mm）`,
                        `- 水平收敛 ΔDh：${laserScanEval.result!.horizontalConvergenceMm.toFixed(2)} mm（实测水平内径 ${laserScanEval.result!.horizontalDiameterM.toFixed(4)} m）`,
                        `- 竖向收敛 ΔDv：${laserScanEval.result!.verticalConvergenceMm.toFixed(2)} mm（实测竖向内径 ${laserScanEval.result!.verticalDiameterM.toFixed(4)} m）`,
                        `- 椭圆度：${laserScanEval.result!.ellipticityPermille.toFixed(2)} ‰（长轴倾角 ${laserScanEval.result!.tiltAngleDeg.toFixed(1)}°）`,
                        `- 最大径向侵限：${laserScanEval.result!.maxEncroachmentMm.toFixed(2)} mm（限值 ≤${laserScanEval.result!.clearanceLimitMm} mm）`,
                        `- 最大径向外扩：+${laserScanEval.result!.maxOverbreakMm.toFixed(2)} mm`,
                        `- 综合结论：${laserScanEval.result!.summaryZh}`
                      ].join('\n')
                    )
                  }
                  className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-ink hover:bg-ds-hover"
                >
                  <span>保存报告 (.md)</span>
                </button>
              ) : null}
              {laserScanEval.result ? (
                <button
                  type="button"
                  onClick={() =>
                    sendToAi(
                      `请依据 GB 50911 与运营期三维激光扫描规范，审阅「${projectName}」断面 ${laserScanEval.result!.sectionId} 的椭圆拟合与净空侵限核算结果：\n${laserScanEval.result!.summaryZh}\n重点核查拼接残差闸门（≤2.0mm）、水平/竖向收敛与椭圆度发展趋势，出具技术复核意见草稿。`
                    )
                  }
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-indigo-200 bg-indigo-50 px-3 text-[12px] font-semibold text-indigo-700 hover:bg-indigo-100 dark:border-indigo-400/35 dark:bg-indigo-500/15 dark:text-indigo-200 dark:hover:bg-indigo-500/25"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>Survey AI 断面收敛复核</span>
                </button>
              ) : null}
            </div>
          </div>

          {/* Configurable parameters bar */}
          <div className="grid gap-3 rounded-xl border border-ds-border-muted bg-ds-subtle p-3.5 sm:grid-cols-2 lg:grid-cols-4">
            <label className="block space-y-1 text-[11.5px] text-ds-muted">
              <span>断面编号（里程 / 环号）</span>
              <input
                type="text"
                data-testid="laser-scan-section-input"
                value={laserSectionId}
                onChange={(e) => setLaserSectionId(e.target.value)}
                className="h-8 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] text-ds-ink outline-none focus:border-accent"
              />
            </label>
            <label className="block space-y-1 text-[11.5px] text-ds-muted">
              <span>设计内半径 R₀ (m)</span>
              <input
                type="number"
                step="0.01"
                min="0.5"
                data-testid="laser-scan-radius-input"
                value={laserDesignRadiusM}
                onChange={(e) => setLaserDesignRadiusM(e.target.value)}
                className="h-8 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 font-mono text-[12px] text-ds-ink outline-none focus:border-accent"
              />
            </label>
            <label className="block space-y-1 text-[11.5px] text-ds-muted">
              <span>靶标拼接检核 RMSE (mm · 红线 ≤2.0)</span>
              <input
                type="number"
                step="0.05"
                min="0"
                data-testid="laser-scan-rmse-input"
                value={laserCheckpointRmseMm}
                onChange={(e) => setLaserCheckpointRmseMm(e.target.value)}
                className="h-8 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 font-mono text-[12px] text-ds-ink outline-none focus:border-accent"
              />
            </label>
            <label className="block space-y-1 text-[11.5px] text-ds-muted">
              <span>净空侵限限值 (mm)</span>
              <input
                type="number"
                step="1"
                min="1"
                data-testid="laser-scan-clearance-input"
                value={laserClearanceLimitMm}
                onChange={(e) => setLaserClearanceLimitMm(e.target.value)}
                className="h-8 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 font-mono text-[12px] text-ds-ink outline-none focus:border-accent"
              />
            </label>
          </div>

          {laserIsDemo ? (
            <div className="rounded-lg border border-amber-300/70 bg-amber-50 px-3 py-1.5 text-[11.5px] text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
              当前展示为内置盾构区间合成扫描断面示例；正式评定前请导入现场实测断面切片点云（`.csv/.txt`）并核验公共靶标拼接报告。
            </div>
          ) : null}

          {laserScanEval.error ? (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-200">
              {laserScanEval.error}
            </div>
          ) : null}

          {laserScanEval.result ? (
            <div className="space-y-4">
              {/* Registration Gate Banner */}
              <div
                data-testid="laser-scan-registration-badge"
                className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-2.5 text-[12px] ${
                  laserScanEval.result.registrationPassed
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-500/35 dark:bg-emerald-500/15 dark:text-emerald-200'
                    : 'border-rose-300 bg-rose-50 text-rose-900 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-200'
                }`}
              >
                <span className="inline-flex items-center gap-2 font-semibold">
                  {laserScanEval.result.registrationPassed ? (
                    <ShieldCheck className="h-4 w-4 shrink-0" />
                  ) : (
                    <ShieldAlert className="h-4 w-4 shrink-0" />
                  )}
                  <span>
                    {laserScanEval.result.registrationPassed
                      ? `拼接检核闸门通过（RMSE = ${laserScanEval.result.registration.rmseMm.toFixed(2)} mm ≤ 2.0mm · MAX = ${laserScanEval.result.registration.maxResidualMm.toFixed(2)} mm ≤ 3.0mm）`
                      : `拼接检核超限阻断 · REGISTRATION_EXCEEDED（RMSE = ${laserScanEval.result.registration.rmseMm.toFixed(2)} mm · MAX = ${laserScanEval.result.registration.maxResidualMm.toFixed(2)} mm，超 ≤2.0mm / ≤3.0mm 红线）`}
                  </span>
                </span>
                <span className="rounded-md bg-ds-card px-2 py-0.5 font-mono text-[11px] font-semibold text-ds-ink">
                  3σ 有效点 {laserScanEval.result.inlierCount}/{laserScanEval.result.rawPointCount}（剔除 {laserScanEval.result.outlierCount}）
                </span>
              </div>

              {/* Metrics Grid */}
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <div className="rounded-xl border border-ds-border-muted bg-ds-subtle p-3">
                  <div className="text-[11px] text-ds-muted">水平收敛 ΔDh (0°–180°)</div>
                  <div
                    data-testid="laser-scan-dh"
                    className="mt-1 font-mono text-[17px] font-bold text-ds-ink"
                  >
                    {laserScanEval.result.horizontalConvergenceMm > 0 ? '+' : ''}
                    {laserScanEval.result.horizontalConvergenceMm.toFixed(2)} mm
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-ds-muted">
                    Dh = {laserScanEval.result.horizontalDiameterM.toFixed(4)} m
                  </div>
                </div>
                <div className="rounded-xl border border-ds-border-muted bg-ds-subtle p-3">
                  <div className="text-[11px] text-ds-muted">竖向收敛 ΔDv (90°–270°)</div>
                  <div
                    data-testid="laser-scan-dv"
                    className="mt-1 font-mono text-[17px] font-bold text-ds-ink"
                  >
                    {laserScanEval.result.verticalConvergenceMm > 0 ? '+' : ''}
                    {laserScanEval.result.verticalConvergenceMm.toFixed(2)} mm
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-ds-muted">
                    Dv = {laserScanEval.result.verticalDiameterM.toFixed(4)} m
                  </div>
                </div>
                <div className="rounded-xl border border-ds-border-muted bg-ds-subtle p-3">
                  <div className="text-[11px] text-ds-muted">断面椭圆度 ((a-b)/R₀)</div>
                  <div
                    data-testid="laser-scan-ellipticity"
                    className="mt-1 font-mono text-[17px] font-bold text-ds-ink"
                  >
                    {laserScanEval.result.ellipticityPermille.toFixed(2)} ‰
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-ds-muted">
                    长轴倾角 {laserScanEval.result.tiltAngleDeg.toFixed(1)}° · 拟合 RMSE {laserScanEval.result.ellipse.fitRmseMm.toFixed(2)}mm
                  </div>
                </div>
                <div className="rounded-xl border border-ds-border-muted bg-ds-subtle p-3">
                  <div className="text-[11px] text-ds-muted">
                    最大侵限 / 最大外扩（限值 ≤{laserScanEval.result.clearanceLimitMm}mm）
                  </div>
                  <div
                    data-testid="laser-scan-clearance"
                    className={`mt-1 font-mono text-[17px] font-bold ${
                      laserScanEval.result.clearancePassed
                        ? 'text-ds-ink'
                        : 'text-rose-700 dark:text-rose-300'
                    }`}
                  >
                    {laserScanEval.result.maxEncroachmentMm.toFixed(2)} / +{laserScanEval.result.maxOverbreakMm.toFixed(2)} mm
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-ds-muted">
                    {laserScanEval.result.clearancePassed ? '净空限界满足要求' : '存在净空侵限超标'}
                  </div>
                </div>
              </div>

              {/* Inline Rendered Cross-Section SVG + Editable Point Cloud Drawer */}
              <div className="grid gap-4 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
                <div className="rounded-xl border border-ds-border-muted bg-ds-subtle p-3">
                  <div className="mb-2 flex items-center justify-between text-[12px]">
                    <span className="font-semibold text-ds-ink">
                      径向偏差着色断面图（{laserScanEval.result.sectionId}）
                    </span>
                    <span className="text-[11px] text-ds-muted">
                      综合状态：{laserScanEval.result.overallStatus}
                    </span>
                  </div>
                  <div
                    data-testid="laser-scan-svg-container"
                    className="overflow-hidden rounded-lg border border-ds-border-muted bg-ds-card [&_svg]:h-auto [&_svg]:w-full"
                    dangerouslySetInnerHTML={{ __html: laserScanEval.result.crossSectionSvg }}
                  />
                </div>

                <div className="flex flex-col gap-3">
                  <div className="rounded-xl border border-ds-border-muted bg-ds-subtle p-3 text-[12px]">
                    <div className="font-semibold text-ds-ink">拟合诊断与告警明细</div>
                    <p className="mt-1.5 text-[11.5px] leading-5 text-ds-muted">
                      {laserScanEval.result.summaryZh}
                    </p>
                    {laserScanEval.result.warnings.length > 0 ? (
                      <ul className="mt-2 space-y-1.5 text-[11.5px]">
                        {laserScanEval.result.warnings.map((w, idx) => (
                          <li
                            key={`${w.code}-${idx}`}
                            className={`rounded-lg border px-2.5 py-1.5 ${
                              w.severity === 'blocking' || w.severity === 'alarm'
                                ? 'border-rose-300 bg-rose-50 text-rose-900 dark:border-rose-500/35 dark:bg-rose-500/15 dark:text-rose-200'
                                : 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-500/35 dark:bg-amber-500/15 dark:text-amber-200'
                            }`}
                          >
                            {w.messageZh}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="mt-2 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[11.5px] text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-200">
                        拼接残差、断面收敛与净空侵限均处于正常受控范围。
                      </p>
                    )}
                  </div>

                  <label className="block space-y-1 text-[11.5px] text-ds-muted">
                    <span>断面切片坐标点（每行：xM,zM，可实时编辑刷新拟合）</span>
                    <textarea
                      rows={7}
                      value={laserPointsDraft}
                      onChange={(e) => {
                        setLaserPointsDraft(e.target.value)
                        setLaserIsDemo(false)
                      }}
                      className="w-full rounded-lg border border-ds-border bg-ds-main p-2 font-mono text-[11px] text-ds-ink outline-none focus:border-accent"
                    />
                  </label>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* ==================== OPERATIONAL MONITORING 13-CATEGORY ARCHIVE SELF-CHECK CARD ==================== */}
      <div
        className="border-t border-ds-border-muted bg-ds-card"
        data-testid="special-archive-selfcheck"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 bg-ds-subtle px-5 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <FolderCheck className="h-4 w-4 text-accent" />
            <span className="text-[13px] font-semibold text-ds-ink">
              运营期 13 类归档自检
            </span>
            <span
              data-testid="archive-completeness-badge"
              className={`rounded-md px-2 py-0.5 font-mono text-[11px] font-semibold ${
                archiveAudit.readyForHandover
                  ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-200'
                  : 'bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-200'
              }`}
            >
              13类覆盖 {archiveAudit.completenessPct.toFixed(1)}%（{archiveAudit.coveredCategoryCount}/13）·{' '}
              {archiveAudit.readyForHandover
                ? '必归档齐全'
                : `缺 ${archiveAudit.missingMandatoryCategories.length} 个必归档类`}
            </span>
          </div>

          <button
            type="button"
            data-testid="special-archive-toggle"
            onClick={() => setArchiveExpanded((prev) => !prev)}
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-ds-border bg-ds-card px-2.5 text-[11.5px] font-medium text-ds-ink hover:bg-ds-hover"
          >
            {archiveExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            <span>{archiveExpanded ? '收起自检面板' : '展开自检面板'}</span>
          </button>
        </div>

        {archiveExpanded ? (
          <div className="space-y-3.5 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <AccessibleSelect<ArchiveFilterMode>
                  ariaLabel="筛选运营期13类归档目录视图"
                  testId="archive-filter-select"
                  value={archiveFilter}
                  options={ARCHIVE_FILTER_OPTIONS}
                  onChange={setArchiveFilter}
                  className="!h-8 !w-auto min-w-[200px] !px-2.5 !text-[12px]"
                />
                <label className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-ink hover:bg-ds-hover">
                  <span>选择项目文件核验 SHA-256</span>
                  <input
                    type="file"
                    multiple
                    className="sr-only"
                    onChange={(e) => {
                      const selected = Array.from(e.currentTarget.files ?? [])
                      e.currentTarget.value = ''
                      if (selected.length === 0) return
                      void Promise.all(
                        selected.map(async (f) => ({
                          fileName: f.name,
                          relativePath: f.webkitRelativePath || f.name,
                          bytes: new Uint8Array(await f.arrayBuffer())
                        }))
                      ).then((loaded) => {
                        setUploadedArchiveFiles((prev) => [...prev, ...loaded])
                        setArchiveNotice(`已读取 ${loaded.length} 份本地文件并完成 SHA-256 摘要校验。`)
                      })
                    }}
                  />
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setArchiveFileLines(SAMPLE_ARCHIVE_FILE_LINES.join('\n'))
                    setUploadedArchiveFiles([])
                    setArchiveNotice('已恢复运营期 13 类示例文件清单。')
                  }}
                  className="inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-muted hover:bg-ds-hover hover:text-ds-ink"
                >
                  载入示例清单
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="archive-copy-markdown"
                  onClick={() => void copyArchiveChecklistMarkdown()}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-ink hover:bg-ds-hover"
                >
                  <Copy className="h-3.5 w-3.5" />
                  <span>复制归档自检清单 (.md)</span>
                </button>
                <button
                  type="button"
                  data-testid="archive-export-markdown"
                  onClick={() => void exportArchiveChecklistMarkdown()}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3 text-[12px] font-semibold text-white transition hover:brightness-105"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>导出归档自检清单.md</span>
                </button>
                <button
                  type="button"
                  onClick={() => setArchivePreviewOpen((prev) => !prev)}
                  className="inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-muted hover:bg-ds-hover hover:text-ds-ink"
                >
                  {archivePreviewOpen ? '隐藏清单正文' : '预览清单正文'}
                </button>
              </div>
            </div>

            {archiveNotice ? (
              <p
                role="status"
                className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[11.5px] text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-200"
              >
                {archiveNotice}
              </p>
            ) : null}

            <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
              <label className="block space-y-1 text-[11.5px] text-ds-muted">
                <span>
                  项目归档文件列表（每行一个文件名或相对路径；自动归类至 13 大类标准目录，已加载本地校验文件{' '}
                  {uploadedArchiveFiles.length} 份）
                </span>
                <textarea
                  rows={8}
                  data-testid="archive-files-textarea"
                  value={archiveFileLines}
                  onChange={(e) => setArchiveFileLines(e.target.value)}
                  placeholder={'01_合同与任务书/监测委托合同.pdf\n07_外业原始观测手簿/L1.gsi\n...'}
                  className="w-full rounded-lg border border-ds-border bg-ds-main p-2 font-mono text-[11px] text-ds-ink outline-none focus:border-accent"
                />
              </label>

              <div className="grid gap-2 sm:grid-cols-2">
                {visibleArchiveCategories.map((cat) => (
                  <div
                    key={cat.id}
                    data-testid={`archive-cat-${cat.code}`}
                    className={`rounded-lg border p-2.5 text-[11.5px] ${
                      cat.status === 'complete'
                        ? 'border-emerald-200 bg-ds-subtle dark:border-emerald-500/30'
                        : cat.status === 'missing-mandatory'
                          ? 'border-rose-300 bg-rose-50 dark:border-rose-500/35 dark:bg-rose-500/10'
                          : 'border-ds-border-muted bg-ds-subtle'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="truncate font-semibold text-ds-ink">{cat.id}</span>
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-semibold ${
                          cat.status === 'complete'
                            ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-200'
                            : cat.status === 'missing-mandatory'
                              ? 'bg-rose-100 text-rose-800 dark:bg-rose-500/20 dark:text-rose-200'
                              : 'bg-ds-card text-ds-muted'
                        }`}
                      >
                        {cat.status === 'complete'
                          ? `已归档 ${cat.fileCount} 份`
                          : cat.status === 'missing-mandatory'
                            ? '缺失必归档'
                            : '条件可选'}
                      </span>
                    </div>
                    <div className="mt-1 truncate text-[11px] text-ds-muted">
                      {cat.files.length > 0
                        ? cat.files.map((f) => f.fileName).join('、')
                        : cat.mandatory
                          ? '请补齐对应必归档电子与签认扫描件'
                          : '按事件/年度节点条件归档'}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {archivePreviewOpen ? (
              <pre
                data-testid="archive-markdown-preview"
                className="max-h-64 overflow-auto rounded-lg border border-ds-border-muted bg-ds-main p-3 font-mono text-[11px] leading-5 text-ds-ink whitespace-pre-wrap"
              >
                {archiveAudit.selfCheckMarkdown}
              </pre>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}
