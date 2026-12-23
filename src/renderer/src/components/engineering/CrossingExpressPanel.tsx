import { useState, type ChangeEvent, type ReactElement } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Download,
  FileSpreadsheet,
  FileText,
  Play,
  Send,
  Upload,
  Zap
} from 'lucide-react'
import { AccessibleSelect, type AccessibleSelectOption } from '../ui/AccessibleSelect'
import { saveGeneratedWorkspaceFileAs } from '../../lib/generated-file-actions'
import {
  buildCrossingExpressArtifacts,
  buildCrossingExpressCards,
  parseAutomatedTotalStationCrossingCsv,
  parseShanghaiHuahuanStaticLevelCsv,
  runCrossingExpressReport,
  type CrossingExpressReportResult,
  type CrossingStage,
  type CrossingWindowInterval
} from '../../../../../kun/src/engineering/survey-crossing-express'

export interface CrossingExpressPanelProps {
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

const SAMPLE_TPS_CSV = [
  '测点,监测项目,上期读数(mm),本期读数(mm),累计变化(mm),时间',
  'ZDC-01,沉降,-5.40,-5.85,-5.85,2026-06-12T12:00:00Z',
  'ZDC-02,沉降,-8.10,-8.65,-8.65,2026-06-12T12:00:00Z',
  'ZSP-01,水平位移,1.80,2.05,2.05,2026-06-12T12:00:00Z',
  'ZSL-01,净空收敛,-3.20,-3.55,-3.55,2026-06-12T12:00:00Z'
].join('\n')

const SAMPLE_HUAHUAN_CSV = [
  '通道/测点,上期沉降(mm),本期沉降(mm),累计沉降(mm),温度℃,采集时间',
  'HH-JLSZ-01,-6.20,-6.50,-6.50,20.4,2026-06-12T12:00:00Z',
  'HH-JLSZ-02,-9.20,-9.75,-9.75,20.6,2026-06-12T12:00:00Z',
  'HH-JLSZ-03,-2.10,-2.22,-2.22,20.1,2026-06-12T12:00:00Z'
].join('\n')

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

async function downloadBinary(
  filename: string,
  bytes: Uint8Array,
  mimeType: string,
  workspaceRoot?: string
): Promise<boolean> {
  if (typeof window !== 'undefined' && typeof window.workwise?.saveWorkspaceFileAs === 'function') {
    const saved = await saveGeneratedWorkspaceFileAs({
      suggestedName: filename,
      workspaceRoot,
      dataBase64: bytesToBase64(bytes),
      mimeType
    })
    if (saved.ok) return true
    if (saved.canceled) return false
  }
  if (typeof document === 'undefined' || typeof URL === 'undefined') return false
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const blob = new Blob([copy], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
  return true
}

async function downloadText(
  filename: string,
  text: string,
  mimeType: string,
  workspaceRoot?: string
): Promise<boolean> {
  if (typeof window !== 'undefined' && typeof window.workwise?.saveWorkspaceFileAs === 'function') {
    const saved = await saveGeneratedWorkspaceFileAs({
      suggestedName: filename,
      workspaceRoot,
      dataBase64: bytesToBase64(new TextEncoder().encode(text)),
      mimeType
    })
    if (saved.ok) return true
    if (saved.canceled) return false
  }
  if (typeof document === 'undefined' || typeof URL === 'undefined') return false
  const blob = new Blob([text], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
  return true
}

export function CrossingExpressPanel({
  projectId,
  projectName: initialProjectName = '盾构下穿既有地铁保护区高频监测项目',
  workspaceRoot,
  locale = 'zh-CN',
  runtimeReady = false,
  runtimeRequest,
  onSendToWrite
}: CrossingExpressPanelProps): ReactElement {
  const isZh = locale.startsWith('zh')

  const [projectName, setProjectName] = useState(initialProjectName)
  const [lineSection, setLineSection] = useState('地铁 3 号线上行线 K12+280~K12+420')
  const [crossingStage, setCrossingStage] = useState<CrossingStage>('directly-under')
  const [windowInterval, setWindowInterval] = useState<CrossingWindowInterval>('4h')
  const [windowStartIso, setWindowStartIso] = useState('2026-06-12T08:00:00Z')
  const [windowEndIso, setWindowEndIso] = useState('2026-06-12T12:00:00Z')
  const [workCondition, setWorkCondition] = useState('盾构刀盘正穿既有上行线外边线，推进环号 #148，土仓压力 0.24MPa')
  const [warnCumMm, setWarnCumMm] = useState('8')
  const [alarmCumMm, setAlarmCumMm] = useState('12')
  const [warnRate, setWarnRate] = useState('2.0')
  const [alarmRate, setAlarmRate] = useState('3.0')

  const [tpsCsv, setTpsCsv] = useState('')
  const [huahuanCsv, setHuahuanCsv] = useState('')
  const [result, setResult] = useState<CrossingExpressReportResult | null>(null)
  const [summarySvg, setSummarySvg] = useState<string>('')
  const [cardPlatform, setCardPlatform] = useState<'bulletin' | 'dingtalk' | 'lark'>('bulletin')
  const [dingtalkCard, setDingtalkCard] = useState<Record<string, unknown> | null>(null)
  const [larkCard, setLarkCard] = useState<Record<string, unknown> | null>(null)
  const [errorText, setErrorText] = useState<string | null>(null)
  const [noticeText, setNoticeText] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)

  const stageOptions: AccessibleSelectOption<CrossingStage>[] = [
    { value: 'approaching', label: isZh ? '临近穿越前阶段' : 'Approaching' },
    { value: 'directly-under', label: isZh ? '正穿/近距下穿关键阶段' : 'Directly Under' },
    { value: 'passing-tail', label: isZh ? '盾尾通过与同步注浆阶段' : 'Passing Tail' },
    { value: 'post-crossing', label: isZh ? '穿后稳定跟踪阶段' : 'Post Crossing' }
  ]

  const intervalOptions: AccessibleSelectOption<CrossingWindowInterval>[] = [
    { value: '15min', label: isZh ? '15 分钟高频快报' : '15-min Express' },
    { value: '2h', label: isZh ? '2 小时加密快报' : '2-hour Express' },
    { value: '4h', label: isZh ? '4 小时联合快报' : '4-hour Express' }
  ]

  const handleLoadSample = (): void => {
    setTpsCsv(SAMPLE_TPS_CSV)
    setHuahuanCsv(SAMPLE_HUAHUAN_CSV)
    setErrorText(null)
    setNoticeText(
      isZh
        ? '已载入自动化全站仪（4点）+ 上海华桓静力水准（3点）正穿联合观测示例。'
        : 'Loaded sample Automated Total Station + Shanghai Huahuan Static Level records.'
    )
  }

  const handleUploadFile = (target: 'tps' | 'huahuan') => async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0]
    if (!file) return
    const text = await file.text()
    if (target === 'tps') setTpsCsv(text)
    else setHuahuanCsv(text)
    e.target.value = ''
  }

  const handleGenerate = (): void => {
    setErrorText(null)
    setNoticeText(null)
    try {
      const totalStationRecords = parseAutomatedTotalStationCrossingCsv(tpsCsv, windowEndIso)
      const staticLevelRecords = parseShanghaiHuahuanStaticLevelCsv(huahuanCsv, windowEndIso)
      if (totalStationRecords.length === 0 && staticLevelRecords.length === 0) {
        throw new Error(
          isZh
            ? '请先粘贴或导入自动化全站仪 / 上海华桓静力水准监测数据（或点击「载入联合示例」）。'
            : 'Please provide Total Station or Shanghai Huahuan static level records first.'
        )
      }
      const report = runCrossingExpressReport({
        projectName,
        lineSection,
        crossingStage,
        windowInterval,
        windowStartIso,
        windowEndIso,
        workCondition,
        thresholds: {
          warningCumulativeMm: Number(warnCumMm) || 8,
          alarmCumulativeMm: Number(alarmCumMm) || 12,
          warningRateMmPerDay: Number(warnRate) || 2.0,
          alarmRateMmPerDay: Number(alarmRate) || 3.0
        },
        totalStationRecords,
        staticLevelRecords
      })
      const cards = buildCrossingExpressCards(report)
      setResult(report)
      setSummarySvg(cards.summarySvg)
      setDingtalkCard(cards.dingtalkCard)
      setLarkCard(cards.larkCard)
      setNoticeText(
        isZh
          ? `已生成 ${report.windowIntervalLabelZh}（纳入 ${report.totalPointCount} 点：全站仪 ${report.totalStationCount} 点 + 华桓静力水准 ${report.staticLevelCount} 点）。`
          : `Generated ${report.windowInterval} crossing express (${report.totalPointCount} points).`
      )
      if (runtimeReady && runtimeRequest) {
        void runtimeRequest('/v1/engineering/monitoring/v070/crossing-express', 'POST', {
          projectId,
          projectName,
          lineSection,
          crossingStage,
          windowInterval,
          windowStartIso,
          windowEndIso,
          workCondition,
          thresholds: {
            warningCumulativeMm: Number(warnCumMm) || 8,
            alarmCumulativeMm: Number(alarmCumMm) || 12,
            warningRateMmPerDay: Number(warnRate) || 2.0,
            alarmRateMmPerDay: Number(alarmRate) || 3.0
          },
          totalStationRecords,
          staticLevelRecords
        }).catch(() => undefined)
      }
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error))
    }
  }

  const handleExportFormat = async (format: 'xlsx' | 'docx' | 'pdf' | 'md'): Promise<void> => {
    if (!result) return
    setExporting(true)
    try {
      const stem = `${projectName.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 36)}_${result.windowInterval}_穿越快报`
      if (format === 'md') {
        const saved = await downloadText(`${stem}.md`, result.expressReportMarkdown, 'text/markdown;charset=utf-8', workspaceRoot)
        if (saved) setNoticeText(isZh ? `已导出 Markdown 快报：${stem}.md` : `Exported ${stem}.md`)
        return
      }
      const artifacts = await buildCrossingExpressArtifacts(result)
      if (format === 'xlsx') {
        const saved = await downloadBinary(
          `${stem}_A3横版.xlsx`,
          artifacts.xlsxBytes,
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          workspaceRoot
        )
        if (saved) setNoticeText(isZh ? `已导出 A3 横版 Excel 快报：${stem}_A3横版.xlsx` : `Exported A3 landscape XLSX.`)
      } else if (format === 'docx') {
        const saved = await downloadBinary(
          `${stem}_A3横版.docx`,
          artifacts.docxBytes,
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          workspaceRoot
        )
        if (saved) setNoticeText(isZh ? `已导出 A3 横版 Word 快报：${stem}_A3横版.docx` : `Exported A3 landscape DOCX.`)
      } else {
        const saved = await downloadBinary(`${stem}_A3横版.pdf`, artifacts.pdfBytes, 'application/pdf', workspaceRoot)
        if (saved) setNoticeText(isZh ? `已导出 A3 横版 PDF 快报：${stem}_A3横版.pdf` : `Exported A3 landscape PDF.`)
      }
    } finally {
      setExporting(false)
    }
  }

  const handleCopyImCard = async (): Promise<void> => {
    if (!result) return
    const text =
      cardPlatform === 'bulletin'
        ? result.imBulletinText
        : JSON.stringify(cardPlatform === 'dingtalk' ? dingtalkCard : larkCard, null, 2)
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
    }
    setNoticeText(isZh ? '已复制群播报/卡片内容到剪贴板。' : 'Copied bulletin/card payload.')
  }

  const handleSendToWrite = async (): Promise<void> => {
    if (!result) return
    const fileName = `${projectName.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 36)}_${result.windowInterval}_穿越快报.md`
    if (onSendToWrite) {
      await onSendToWrite({
        fileName,
        markdown: result.expressReportMarkdown,
        projectName,
        reportType: 'crossing_express'
      })
      setNoticeText(isZh ? `已将《${fileName}》推送至写作工作区精修。` : `Sent ${fileName} to Write workspace.`)
      return
    }
    if (workspaceRoot && typeof window !== 'undefined' && typeof window.workwise?.writeWorkspaceFile === 'function') {
      await window.workwise.writeWorkspaceFile({
        workspaceRoot,
        path: fileName,
        content: result.expressReportMarkdown
      })
      setNoticeText(isZh ? `已写入工作区：${fileName}` : `Saved ${fileName}`)
    }
  }

  const alertTone = (state: 'normal' | 'warning' | 'alarm'): string =>
    state === 'alarm'
      ? 'border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-200'
      : state === 'warning'
        ? 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-200'
        : 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-200'

  const alertStateLabel = (state: 'normal' | 'warning' | 'alarm'): string =>
    state === 'alarm'
      ? (isZh ? '红色报警' : 'Red Alarm')
      : state === 'warning'
        ? (isZh ? '黄色预警' : 'Yellow Warning')
        : (isZh ? '正常受控' : 'Normal')

  return (
    <div
      data-testid="crossing-express-panel"
      className="space-y-4 rounded-xl border border-ds-border-muted bg-ds-card p-5 pb-7 text-ds-ink"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-ds-border-muted pb-3.5">
        <div>
          <h3 className="flex items-center gap-2 text-[15px] font-semibold text-ds-ink">
            <Zap className="h-4 w-4 text-accent" />
            <span>{isZh ? '穿越工况高频联合快报工作台（15min / 2h / 4h）' : 'Crossing High-Frequency Joint Express Workbench'}</span>
          </h3>
          <p className="mt-1 text-[12px] text-ds-muted">
            {isZh
              ? '原生接入自动化全站仪 + 上海华桓静力水准数据，双控核验累计与等效日速率，一键输出 A3 横版 .xlsx / .docx / .pdf 与钉钉/飞书卡片。'
              : 'Ingest Automated Total Station + Shanghai Huahuan static level data and export A3 landscape .xlsx/.docx/.pdf + IM cards.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="crossing-load-sample"
            onClick={handleLoadSample}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-ds-border-muted bg-ds-subtle px-3 text-[12px] font-medium text-ds-ink hover:border-accent/50"
          >
            <FileSpreadsheet className="h-3.5 w-3.5 text-accent" />
            <span>{isZh ? '载入联合示例' : 'Load Sample'}</span>
          </button>
          <button
            type="button"
            data-testid="crossing-generate-btn"
            onClick={handleGenerate}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[12px] font-semibold text-white hover:brightness-105"
          >
            <Play className="h-3.5 w-3.5" />
            <span>{isZh ? '生成联合快报' : 'Generate Express'}</span>
          </button>
        </div>
      </div>

      {/* Metadata & Dual-Control Parameters */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="block text-[11.5px]">
          <span className="mb-1 block font-medium text-ds-muted">{isZh ? '工程名称' : 'Project'}</span>
          <input
            value={projectName}
            onChange={(e) => setProjectName(e.target.value)}
            className="h-8 w-full rounded-lg border border-ds-border-muted bg-ds-subtle px-2.5 text-[12px] text-ds-ink outline-none focus:border-accent"
          />
        </label>
        <label className="block text-[11.5px]">
          <span className="mb-1 block font-medium text-ds-muted">{isZh ? '影响线路区段' : 'Line Section'}</span>
          <input
            value={lineSection}
            onChange={(e) => setLineSection(e.target.value)}
            className="h-8 w-full rounded-lg border border-ds-border-muted bg-ds-subtle px-2.5 text-[12px] text-ds-ink outline-none focus:border-accent"
          />
        </label>
        <div className="text-[11.5px]">
          <span className="mb-1 block font-medium text-ds-muted">{isZh ? '穿越施工阶段' : 'Crossing Stage'}</span>
          <AccessibleSelect
            value={crossingStage}
            options={stageOptions}
            onChange={setCrossingStage}
            ariaLabel={isZh ? '穿越施工阶段' : 'Crossing stage'}
            testId="crossing-stage-select"
          />
        </div>
        <div className="text-[11.5px]">
          <span className="mb-1 block font-medium text-ds-muted">{isZh ? '出报频次口径' : 'Cadence'}</span>
          <AccessibleSelect
            value={windowInterval}
            options={intervalOptions}
            onChange={setWindowInterval}
            ariaLabel={isZh ? '出报频次' : 'Window interval'}
            testId="crossing-interval-select"
          />
        </div>
      </div>

      {/* Window Times + Thresholds */}
      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-6">
        <label className="col-span-2 block text-[11px] md:col-span-1">
          <span className="mb-1 block text-ds-muted">{isZh ? '起始时间' : 'Start ISO'}</span>
          <input
            value={windowStartIso}
            onChange={(e) => setWindowStartIso(e.target.value)}
            className="h-7 w-full rounded-md border border-ds-border-muted bg-ds-subtle px-2 font-mono text-[11px] text-ds-ink"
          />
        </label>
        <label className="col-span-2 block text-[11px] md:col-span-1">
          <span className="mb-1 block text-ds-muted">{isZh ? '截止时间' : 'End ISO'}</span>
          <input
            value={windowEndIso}
            onChange={(e) => setWindowEndIso(e.target.value)}
            className="h-7 w-full rounded-md border border-ds-border-muted bg-ds-subtle px-2 font-mono text-[11px] text-ds-ink"
          />
        </label>
        <label className="block text-[11px]">
          <span className="mb-1 block text-ds-muted">{isZh ? '累计预警(mm)' : 'Warn Cum'}</span>
          <input value={warnCumMm} onChange={(e) => setWarnCumMm(e.target.value)} className="h-7 w-full rounded-md border border-ds-border-muted bg-ds-subtle px-2 font-mono text-[11px] text-ds-ink" />
        </label>
        <label className="block text-[11px]">
          <span className="mb-1 block text-ds-muted">{isZh ? '累计报警(mm)' : 'Alarm Cum'}</span>
          <input value={alarmCumMm} onChange={(e) => setAlarmCumMm(e.target.value)} className="h-7 w-full rounded-md border border-ds-border-muted bg-ds-subtle px-2 font-mono text-[11px] text-ds-ink" />
        </label>
        <label className="block text-[11px]">
          <span className="mb-1 block text-ds-muted">{isZh ? '日速率预警' : 'Warn Rate'}</span>
          <input value={warnRate} onChange={(e) => setWarnRate(e.target.value)} className="h-7 w-full rounded-md border border-ds-border-muted bg-ds-subtle px-2 font-mono text-[11px] text-ds-ink" />
        </label>
        <label className="block text-[11px]">
          <span className="mb-1 block text-ds-muted">{isZh ? '日速率报警' : 'Alarm Rate'}</span>
          <input value={alarmRate} onChange={(e) => setAlarmRate(e.target.value)} className="h-7 w-full rounded-md border border-ds-border-muted bg-ds-subtle px-2 font-mono text-[11px] text-ds-ink" />
        </label>
      </div>

      <label className="block text-[11.5px]">
        <span className="mb-1 block font-medium text-ds-muted">{isZh ? '当前施工工况备注' : 'Work Condition'}</span>
        <input
          value={workCondition}
          onChange={(e) => setWorkCondition(e.target.value)}
          className="h-8 w-full rounded-lg border border-ds-border-muted bg-ds-subtle px-2.5 text-[12px] text-ds-ink"
        />
      </label>

      {/* Dual-Source Ingestion Textareas */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <div className="rounded-lg border border-ds-border-muted bg-ds-subtle p-3">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="text-[12px] font-semibold text-ds-ink">
              {isZh ? '1. 自动化全站仪观测数据 (CSV/TSV)' : '1. Automated Total Station (CSV/TSV)'}
            </span>
            <label className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-ds-border-muted bg-ds-card px-2 py-0.5 text-[11px] text-ds-muted hover:text-ds-ink">
              <Upload className="h-3 w-3" />
              <span>{isZh ? '导入文件' : 'Import'}</span>
              <input type="file" accept=".csv,.tsv,.txt" className="hidden" onChange={(e) => void handleUploadFile('tps')(e)} />
            </label>
          </div>
          <textarea
            data-testid="crossing-tps-input"
            rows={5}
            value={tpsCsv}
            onChange={(e) => setTpsCsv(e.target.value)}
            placeholder={isZh ? '测点,监测项目,上期读数,本期读数,累计变化,时间' : 'pointId,itemType,prevMm,currentMm,cumulativeMm,timestampIso'}
            className="w-full rounded-md border border-ds-border-muted bg-ds-card p-2 font-mono text-[11px] text-ds-ink outline-none focus:border-accent"
          />
        </div>

        <div className="rounded-lg border border-ds-border-muted bg-ds-subtle p-3">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="text-[12px] font-semibold text-ds-ink">
              {isZh ? '2. 上海华桓静力水准数据 (CSV/TSV)' : '2. Shanghai Huahuan Static Level (CSV/TSV)'}
            </span>
            <label className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-ds-border-muted bg-ds-card px-2 py-0.5 text-[11px] text-ds-muted hover:text-ds-ink">
              <Upload className="h-3 w-3" />
              <span>{isZh ? '导入文件' : 'Import'}</span>
              <input type="file" accept=".csv,.tsv,.txt" className="hidden" onChange={(e) => void handleUploadFile('huahuan')(e)} />
            </label>
          </div>
          <textarea
            data-testid="crossing-huahuan-input"
            rows={5}
            value={huahuanCsv}
            onChange={(e) => setHuahuanCsv(e.target.value)}
            placeholder={isZh ? '通道/测点,上期沉降,本期沉降,累计沉降,温度℃,时间' : 'pointId,prevMm,currentMm,cumulativeMm,temperatureC,timestampIso'}
            className="w-full rounded-md border border-ds-border-muted bg-ds-card p-2 font-mono text-[11px] text-ds-ink outline-none focus:border-accent"
          />
        </div>
      </div>

      {errorText ? (
        <div className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-[12px] text-rose-800 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-200">
          {errorText}
        </div>
      ) : null}

      {noticeText ? (
        <div data-testid="crossing-notice" className="rounded-lg border border-accent/30 bg-accent/10 px-3 py-2 text-[12px] text-ds-ink">
          {noticeText}
        </div>
      ) : null}

      {/* Result Preview & A3 Landscape Export Bar */}
      {result ? (
        <div data-testid="crossing-result-section" className="space-y-4 border-t border-ds-border-muted pt-4">
          <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
            <div className={`rounded-lg border px-3 py-2 ${alertTone(result.overallAlertState)}`}>
              <p className="text-[11px] opacity-80">{isZh ? '综合双控状态' : 'Overall State'}</p>
              <p data-testid="crossing-overall-state" className="mt-0.5 text-[15px] font-bold">
                {alertStateLabel(result.overallAlertState)}
              </p>
            </div>
            <div className={`rounded-lg border px-3 py-2 ${alertTone(result.cumulativeAlertState)}`}>
              <p className="text-[11px] opacity-80">{isZh ? '累计控制线' : 'Cumulative Line'}</p>
              <p className="mt-0.5 text-[15px] font-bold">{alertStateLabel(result.cumulativeAlertState)}</p>
            </div>
            <div className={`rounded-lg border px-3 py-2 ${alertTone(result.rateAlertState)}`}>
              <p className="text-[11px] opacity-80">{isZh ? '等效日速率控制线' : 'Rate Line'}</p>
              <p className="mt-0.5 text-[15px] font-bold">{alertStateLabel(result.rateAlertState)}</p>
            </div>
            <div className="rounded-lg border border-ds-border-muted bg-ds-subtle px-3 py-2">
              <p className="text-[11px] text-ds-muted">{isZh ? '测点统计 / 超限点数' : 'Points / Exceeded'}</p>
              <p className="mt-0.5 text-[15px] font-bold tabular-nums text-ds-ink">
                {result.totalPointCount} / <span className={result.exceededPoints.length > 0 ? 'text-rose-600' : 'text-emerald-600'}>{result.exceededPoints.length}</span>
              </p>
            </div>
          </div>

          {/* Export Action Bar */}
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-ds-border-muted bg-ds-subtle p-2.5">
            <span className="text-[11.5px] font-semibold text-ds-muted">
              {isZh ? 'A3 横版联合快报直出：' : 'A3 Landscape Export:'}
            </span>
            <button
              type="button"
              data-testid="crossing-export-xlsx"
              disabled={exporting}
              onClick={() => void handleExportFormat('xlsx')}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-ds-border-muted bg-ds-card px-2.5 text-[11.5px] font-medium text-ds-ink hover:border-accent/50"
            >
              <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-600" />
              <span>A3 .xlsx</span>
            </button>
            <button
              type="button"
              data-testid="crossing-export-docx"
              disabled={exporting}
              onClick={() => void handleExportFormat('docx')}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-ds-border-muted bg-ds-card px-2.5 text-[11.5px] font-medium text-ds-ink hover:border-accent/50"
            >
              <FileText className="h-3.5 w-3.5 text-blue-600" />
              <span>A3 .docx</span>
            </button>
            <button
              type="button"
              data-testid="crossing-export-pdf"
              disabled={exporting}
              onClick={() => void handleExportFormat('pdf')}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-ds-border-muted bg-ds-card px-2.5 text-[11.5px] font-medium text-ds-ink hover:border-accent/50"
            >
              <Download className="h-3.5 w-3.5 text-rose-600" />
              <span>A3 .pdf</span>
            </button>
            <button
              type="button"
              onClick={() => void handleExportFormat('md')}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-ds-border-muted bg-ds-card px-2.5 text-[11.5px] font-medium text-ds-ink hover:border-accent/50"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Markdown</span>
            </button>
            <button
              type="button"
              data-testid="crossing-send-to-write"
              onClick={() => void handleSendToWrite()}
              className="ml-auto inline-flex h-7 items-center gap-1 rounded-md bg-accent px-3 text-[11.5px] font-semibold text-white hover:brightness-105"
            >
              <Send className="h-3.5 w-3.5" />
              <span>{isZh ? '推送至写作工作区精修' : 'Send to Write'}</span>
            </button>
          </div>

          {/* Embedded SVG Chart */}
          {summarySvg ? (
            <div
              data-testid="crossing-svg-container"
              className="overflow-x-auto rounded-xl border border-ds-border-muted bg-white p-3"
              dangerouslySetInnerHTML={{ __html: summarySvg }}
            />
          ) : null}

          {/* Extremes Summary Table */}
          <div className="overflow-x-auto rounded-xl border border-ds-border-muted">
            <table className="min-w-full text-left text-[12px]">
              <thead className="border-b border-ds-border-muted bg-ds-subtle text-[11px] text-ds-muted">
                <tr>
                  <th className="px-3 py-2 font-medium">{isZh ? '监测源与项目' : 'Source & Item'}</th>
                  <th className="px-3 py-2 font-medium">{isZh ? '点数' : 'Pts'}</th>
                  <th className="px-3 py-2 font-medium">{isZh ? '累计最大负值' : 'Max Neg Cum'}</th>
                  <th className="px-3 py-2 font-medium">{isZh ? '最大等效日速率' : 'Max Rate'}</th>
                  <th className="px-3 py-2 font-medium">{isZh ? '状态' : 'State'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ds-border-muted">
                {result.itemSummaries.map((sum) => (
                  <tr key={sum.groupKey}>
                    <td className="px-3 py-2 font-medium text-ds-ink">{sum.labelZh}</td>
                    <td className="px-3 py-2 tabular-nums">{sum.pointCount}</td>
                    <td className="px-3 py-2 font-mono tabular-nums">
                      {sum.maxNegativeCumulative
                        ? `${sum.maxNegativeCumulative.pointId} (${sum.maxNegativeCumulative.cumulativeMm.toFixed(2)}mm)`
                        : '—'}
                    </td>
                    <td className="px-3 py-2 font-mono tabular-nums">
                      {sum.maxAbsRate
                        ? `${sum.maxAbsRate.pointId} (${sum.maxAbsRate.equivalentDailyRateMmPerDay.toFixed(2)}mm/d)`
                        : '—'}
                    </td>
                    <td className="px-3 py-2">
                      {sum.alertState === 'normal' ? (
                        <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-300">
                          <CheckCircle2 className="h-3.5 w-3.5" /> 正常
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 font-semibold text-rose-600 dark:text-rose-300">
                          <AlertTriangle className="h-3.5 w-3.5" /> {sum.alertState} ({sum.exceededCount})
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* DingTalk / Lark Card & IM Bulletin */}
          <div className="overflow-hidden rounded-xl border border-ds-border-muted bg-ds-card">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ds-border-muted bg-ds-subtle px-3 py-2">
              <div className="inline-flex rounded-md border border-ds-border-muted bg-ds-card p-0.5 text-[11px]">
                {(
                  [
                    ['bulletin', isZh ? 'IM 快报正文' : 'IM Bulletin'],
                    ['dingtalk', isZh ? '钉钉 ActionCard' : 'DingTalk Card'],
                    ['lark', isZh ? '飞书互动卡片' : 'Lark Card']
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setCardPlatform(k)}
                    className={`rounded px-2 py-0.5 font-medium ${cardPlatform === k ? 'bg-accent text-white' : 'text-ds-muted'}`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => void handleCopyImCard()}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-ds-border-muted bg-ds-card px-2.5 text-[11px] font-medium text-ds-ink"
              >
                <Copy className="h-3 w-3" />
                <span>{isZh ? '复制推送内容' : 'Copy'}</span>
              </button>
            </div>
            <pre className="max-h-56 overflow-auto whitespace-pre-wrap p-3 font-mono text-[11px] leading-relaxed text-ds-ink">
              {cardPlatform === 'bulletin'
                ? result.imBulletinText
                : JSON.stringify(cardPlatform === 'dingtalk' ? dingtalkCard : larkCard, null, 2)}
            </pre>
          </div>
        </div>
      ) : null}
    </div>
  )
}
