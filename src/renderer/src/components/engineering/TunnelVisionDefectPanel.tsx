import { useMemo, useState, type ReactElement } from 'react'
import { AlertTriangle, CheckCircle2, Eye, Plus, ScanSearch, ShieldCheck } from 'lucide-react'
import { AccessibleSelect, type AccessibleSelectOption } from '../ui/AccessibleSelect'
import {
  buildDemoTunnelDefects,
  inspectTunnelSurfaceDefects,
  type TunnelDefectKind,
  type TunnelDefectObservation
} from '../../../../../kun/src/engineering/tunnel-vision-defect-engine'

type VisionPresetId = 'soft-clay-crossing' | 'aged-operational'
type DefectKindFilter = 'all' | TunnelDefectKind

export interface TunnelVisionDefectPanelProps {
  projectId?: string
  projectName: string
  isZh: boolean
  runtimeReady?: boolean
  runtimeRequest?: <T>(path: string, method?: 'GET' | 'POST' | 'PATCH' | 'DELETE', body?: unknown) => Promise<T>
  onOpenReportGuardrail?: () => void
}

const DEFECT_KIND_LABELS: Record<TunnelDefectKind, { zh: string; en: string }> = {
  crack: { zh: '管片裂缝', en: 'Lining Crack' },
  leakage: { zh: '渗漏水', en: 'Water Leakage' },
  spalling: { zh: '混凝土剥落', en: 'Concrete Spalling' },
  dislocation: { zh: '管片错台', en: 'Ring Dislocation' },
  joint_opening: { zh: '接缝张开', en: 'Joint Opening' }
}

export function TunnelVisionDefectPanel({
  projectId,
  projectName,
  isZh,
  runtimeReady = false,
  runtimeRequest,
  onOpenReportGuardrail
}: TunnelVisionDefectPanelProps): ReactElement {
  const [preset, setPreset] = useState<VisionPresetId>('soft-clay-crossing')
  const [defects, setDefects] = useState<TunnelDefectObservation[]>(() => buildDemoTunnelDefects('soft-clay-crossing'))
  const [kindFilter, setKindFilter] = useState<DefectKindFilter>('all')
  const [newRing, setNewRing] = useState('228')
  const [newAngle, setNewAngle] = useState('45')
  const [newKind, setNewKind] = useState<TunnelDefectKind>('crack')
  const [newMetric, setNewMetric] = useState('0.36')
  const [syncing, setSyncing] = useState(false)
  const [syncNotice, setSyncNotice] = useState<string | null>(null)
  const [syncError, setSyncError] = useState<string | null>(null)

  const inspection = useMemo(() => {
    return inspectTunnelSurfaceDefects({
      sectionName: `${projectName} · 睿鉴隧道表观巡检区段`,
      defects
    })
  }, [defects, projectName])

  const filteredDefects = useMemo(
    () =>
      kindFilter === 'all'
        ? inspection.evaluatedDefects
        : inspection.evaluatedDefects.filter((d) => d.kind === kindFilter),
    [inspection.evaluatedDefects, kindFilter]
  )

  const presetOptions: AccessibleSelectOption<VisionPresetId>[] = [
    {
      value: 'soft-clay-crossing',
      label: isZh ? '软土盾构下穿影响段巡检（含 IV 级裂缝）' : 'Soft-Clay Crossing Section (Grade IV)'
    },
    {
      value: 'aged-operational',
      label: isZh ? '运营期隧道例行表观巡检（渗漏/剥落）' : 'Operational Routine Inspection'
    }
  ]

  const filterOptions: AccessibleSelectOption<DefectKindFilter>[] = [
    { value: 'all', label: isZh ? `全部病害 (${inspection.totalDefects})` : `All (${inspection.totalDefects})` },
    { value: 'crack', label: isZh ? `管片裂缝 (${inspection.countsByKind.crack})` : `Crack (${inspection.countsByKind.crack})` },
    { value: 'leakage', label: isZh ? `渗漏水 (${inspection.countsByKind.leakage})` : `Leakage (${inspection.countsByKind.leakage})` },
    { value: 'dislocation', label: isZh ? `管片错台 (${inspection.countsByKind.dislocation})` : `Dislocation (${inspection.countsByKind.dislocation})` },
    { value: 'spalling', label: isZh ? `混凝土剥落 (${inspection.countsByKind.spalling})` : `Spalling (${inspection.countsByKind.spalling})` },
    { value: 'joint_opening', label: isZh ? `接缝张开 (${inspection.countsByKind.joint_opening})` : `Joint Opening (${inspection.countsByKind.joint_opening})` }
  ]

  const addKindOptions: AccessibleSelectOption<TunnelDefectKind>[] = [
    { value: 'crack', label: isZh ? '管片裂缝 (mm)' : 'Crack (mm)' },
    { value: 'dislocation', label: isZh ? '管片错台 (mm)' : 'Dislocation (mm)' },
    { value: 'leakage', label: isZh ? '渗漏水 (m²)' : 'Leakage (m²)' },
    { value: 'spalling', label: isZh ? '剥落深度 (mm)' : 'Spalling Depth (mm)' },
    { value: 'joint_opening', label: isZh ? '接缝张开 (mm)' : 'Joint Opening (mm)' }
  ]

  const handlePresetChange = (next: VisionPresetId): void => {
    setPreset(next)
    setDefects(buildDemoTunnelDefects(next))
    setKindFilter('all')
    setSyncNotice(null)
  }

  const handleAddDefect = (): void => {
    const ring = Math.max(1, Math.round(Number(newRing) || 228))
    const angle = Math.max(0, Math.min(360, Number(newAngle) || 45))
    const val = Math.max(0.05, Number(newMetric) || 0.35)
    const id = `DF-${String(defects.length + 1).padStart(2, '0')}`
    const obs: TunnelDefectObservation = {
      defectId: id,
      ringNumber: ring,
      mileageM: 12000 + ring * 1.2,
      angleDeg: angle,
      kind: newKind,
      ...(newKind === 'crack' ? { crackWidthMm: val, crackLengthMm: 680 } : {}),
      ...(newKind === 'dislocation' ? { dislocationMm: val } : {}),
      ...(newKind === 'leakage' ? { leakageAreaM2: val, leakageGrade: val >= 0.8 ? 'drip' : 'damp' } : {}),
      ...(newKind === 'spalling' ? { spallingAreaM2: 0.18, spallingDepthMm: val } : {}),
      ...(newKind === 'joint_opening' ? { jointOpeningMm: val } : {}),
      confidence: 0.94,
      detectorSource: 'manual-verified',
      note: isZh ? '现场人工复核增补病害' : 'Field verified defect'
    }
    setDefects((prev) => [...prev, obs])
  }

  const handleSyncToReportHost = async (): Promise<void> => {
    if (!runtimeReady || !runtimeRequest) {
      setSyncError(isZh ? '当前为离线演示模式，连接运行态后即可自动推送至报告护栏宿主。' : 'Runtime unavailable.')
      return
    }
    setSyncing(true)
    setSyncError(null)
    setSyncNotice(null)
    try {
      const targetProjectId = projectId || 'default-project'
      const listed = await runtimeRequest<{ reports?: Array<{ reportId: string; revision: number }> }>(
        `/v1/engineering/reports/host?projectId=${encodeURIComponent(targetProjectId)}`,
        'GET'
      )
      const existing = listed?.reports?.[0]
      let reportId: string
      if (existing) {
        await runtimeRequest(`/v1/engineering/reports/host/${encodeURIComponent(existing.reportId)}/grounded-fields`, 'POST', {
          expectedRevision: existing.revision,
          groundedFields: inspection.reportFields
        })
        reportId = existing.reportId
      } else {
        const created = await runtimeRequest<{ report: { reportId: string } }>('/v1/engineering/reports/host', 'POST', {
          projectId: targetProjectId,
          title: `${projectName} · 睿鉴隧道表观巡检报告`,
          groundedFields: inspection.reportFields
        })
        reportId = created.report.reportId
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('workwise:report-host-updated', { detail: { projectId: targetProjectId, reportId } }))
      }
      setSyncNotice(
        isZh
          ? `已将 ${inspection.reportFields.length} 项睿鉴病害实测指标同步至确定性报告宿主（${reportId}）。`
          : `Synced ${inspection.reportFields.length} defect fields to report host (${reportId}).`
      )
    } catch (error) {
      setSyncError(error instanceof Error ? error.message : String(error))
    } finally {
      setSyncing(false)
    }
  }

  return (
    <section
      data-testid="monitoring-adv-panel-tunnel-vision"
      aria-label={isZh ? '睿鉴隧道表观视觉巡检工作台' : 'RuiJian Tunnel Visual Defect Inspection'}
      className="space-y-4"
    >
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-end justify-between gap-3 rounded-xl border border-ds-border-muted bg-ds-subtle p-3.5">
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-64">
            <span className="mb-1 block text-[11.5px] font-medium text-ds-muted">
              {isZh ? '睿鉴巡检区段样本' : 'Inspection Preset'}
            </span>
            <AccessibleSelect
              value={preset}
              options={presetOptions}
              onChange={handlePresetChange}
              ariaLabel={isZh ? '选择隧道表观巡检样本' : 'Select tunnel inspection preset'}
              testId="ruijian-preset-select"
            />
          </div>
          <div className="w-44">
            <span className="mb-1 block text-[11.5px] font-medium text-ds-muted">
              {isZh ? '按病害类型筛选' : 'Filter Defect Kind'}
            </span>
            <AccessibleSelect
              value={kindFilter}
              options={filterOptions}
              onChange={setKindFilter}
              ariaLabel={isZh ? '筛选病害类型' : 'Filter defect kind'}
              testId="ruijian-kind-filter"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="ruijian-sync-report-host"
            disabled={syncing}
            onClick={() => void handleSyncToReportHost()}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[12px] font-semibold text-white transition hover:brightness-105 disabled:opacity-50"
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>{isZh ? '同步病害指标至报告宿主' : 'Sync Defects to Report Host'}</span>
          </button>
          {onOpenReportGuardrail ? (
            <button
              type="button"
              onClick={onOpenReportGuardrail}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-ds-border-muted bg-ds-card px-3 text-[12px] font-medium text-ds-ink hover:bg-ds-hover"
            >
              <Eye className="h-3.5 w-3.5 text-accent" />
              <span>{isZh ? '前往 04 报告核验 →' : 'Open Stage 04 →'}</span>
            </button>
          ) : null}
        </div>
      </div>

      {syncNotice ? (
        <div
          data-testid="ruijian-sync-notice"
          role="status"
          className="flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-[12px] text-emerald-800 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-200"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{syncNotice}</span>
        </div>
      ) : null}
      {syncError ? (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-[12px] text-rose-800 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-200"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{syncError}</span>
        </div>
      ) : null}

      {/* KPI Cards */}
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        <div className="rounded-xl border border-ds-border-muted bg-ds-card p-3">
          <p className="text-[11px] text-ds-muted">{isZh ? '综合病害等级' : 'Overall Grade'}</p>
          <p
            data-testid="ruijian-overall-severity"
            className={`mt-0.5 text-[15px] font-bold ${
              inspection.overallSeverity === 'grade_4'
                ? 'text-rose-600 dark:text-rose-400'
                : inspection.overallSeverity === 'grade_3'
                  ? 'text-amber-600 dark:text-amber-400'
                  : 'text-emerald-600 dark:text-emerald-400'
            }`}
          >
            {inspection.overallSeverityLabelZh}
          </p>
        </div>
        <div className="rounded-xl border border-ds-border-muted bg-ds-card p-3">
          <p className="text-[11px] text-ds-muted">{isZh ? '最大管片裂缝宽' : 'Max Crack Width'}</p>
          <p className="mt-0.5 font-mono text-[16px] font-bold text-ds-ink">
            {inspection.maxCrackWidthMm.toFixed(2)} mm
          </p>
        </div>
        <div className="rounded-xl border border-ds-border-muted bg-ds-card p-3">
          <p className="text-[11px] text-ds-muted">{isZh ? '最大管片错台' : 'Max Dislocation'}</p>
          <p className="mt-0.5 font-mono text-[16px] font-bold text-ds-ink">
            {inspection.maxDislocationMm.toFixed(1)} mm
          </p>
        </div>
        <div className="rounded-xl border border-ds-border-muted bg-ds-card p-3">
          <p className="text-[11px] text-ds-muted">{isZh ? '累计渗漏面积' : 'Total Leakage Area'}</p>
          <p className="mt-0.5 font-mono text-[16px] font-bold text-ds-ink">
            {inspection.totalLeakageAreaM2.toFixed(2)} m²
          </p>
        </div>
      </div>

      {/* Unwrapped Mileage-Ring Spatial Defect SVG */}
      <figure className="space-y-2 rounded-xl border border-ds-border-muted bg-ds-card p-3">
        <div
          data-testid="ruijian-unwrapped-svg"
          className="overflow-hidden rounded-lg border border-ds-border-muted bg-white p-1.5 [&>svg]:block [&>svg]:h-auto [&>svg]:w-full"
          dangerouslySetInnerHTML={{ __html: inspection.unwrappedSvg }}
        />
        <figcaption className="text-[11.5px] leading-relaxed text-ds-muted">
          {inspection.summaryZh}
        </figcaption>
      </figure>

      {/* Quick Add Field Defect Record */}
      <article className="space-y-2.5 rounded-xl border border-ds-border-muted bg-ds-card p-4">
        <h3 className="flex items-center gap-1.5 text-[13px] font-semibold text-ds-ink">
          <ScanSearch className="h-4 w-4 text-accent" />
          <span>{isZh ? '人工复核补录 / ONNX 检出结果登记' : 'Add Field Defect Observation'}</span>
        </h3>
        <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-5">
          <label className="space-y-1 text-[11.5px] text-ds-muted">
            <span>{isZh ? '管片环号 R#' : 'Ring #'}</span>
            <input
              data-testid="ruijian-add-ring"
              value={newRing}
              onChange={(e) => setNewRing(e.target.value)}
              className="h-9 w-full rounded-lg border border-ds-border-muted bg-ds-subtle px-2.5 font-mono text-[12px] text-ds-ink"
            />
          </label>
          <label className="space-y-1 text-[11.5px] text-ds-muted">
            <span>{isZh ? '环向角度 (0°~360°)' : 'Angle (deg)'}</span>
            <input
              data-testid="ruijian-add-angle"
              value={newAngle}
              onChange={(e) => setNewAngle(e.target.value)}
              className="h-9 w-full rounded-lg border border-ds-border-muted bg-ds-subtle px-2.5 font-mono text-[12px] text-ds-ink"
            />
          </label>
          <div className="space-y-1 text-[11.5px] text-ds-muted">
            <span className="block">{isZh ? '病害类型' : 'Kind'}</span>
            <AccessibleSelect
              value={newKind}
              options={addKindOptions}
              onChange={setNewKind}
              ariaLabel={isZh ? '选择增补病害类型' : 'Select new defect kind'}
              testId="ruijian-add-kind-select"
            />
          </div>
          <label className="space-y-1 text-[11.5px] text-ds-muted">
            <span>{isZh ? '量测指标值' : 'Metric Value'}</span>
            <input
              data-testid="ruijian-add-metric"
              value={newMetric}
              onChange={(e) => setNewMetric(e.target.value)}
              className="h-9 w-full rounded-lg border border-ds-border-muted bg-ds-subtle px-2.5 font-mono text-[12px] text-ds-ink"
            />
          </label>
          <div className="flex items-end">
            <button
              type="button"
              data-testid="ruijian-add-defect-btn"
              onClick={handleAddDefect}
              className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-accent/60 bg-ds-subtle px-3 text-[12px] font-semibold text-accent hover:bg-accent/10"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{isZh ? '录入展开图' : 'Add Defect'}</span>
            </button>
          </div>
        </div>
      </article>

      {/* Defect Ledger Table */}
      <div className="overflow-x-auto rounded-xl border border-ds-border-muted bg-ds-card">
        <table className="w-full border-collapse text-left text-[12px]">
          <caption className="sr-only">
            {isZh ? '睿鉴隧道表观病害检出台账' : 'RuiJian Tunnel Surface Defect Ledger'}
          </caption>
          <thead className="border-b border-ds-border-muted bg-ds-subtle text-[11px] text-ds-muted">
            <tr>
              <th scope="col" className="px-3 py-2">编号</th>
              <th scope="col" className="px-3 py-2">环号 / 部位</th>
              <th scope="col" className="px-3 py-2">病害类型</th>
              <th scope="col" className="px-3 py-2">量化指标</th>
              <th scope="col" className="px-3 py-2">CJJ/T 202 分级</th>
              <th scope="col" className="px-3 py-2">处置建议</th>
            </tr>
          </thead>
          <tbody data-testid="ruijian-defect-tbody" className="divide-y divide-ds-border-muted">
            {filteredDefects.map((d) => (
              <tr key={d.defectId} className="hover:bg-ds-subtle/60">
                <td className="px-3 py-2 font-mono font-semibold text-ds-ink">{d.defectId}</td>
                <td className="px-3 py-2 text-ds-ink">
                  R#{d.ringNumber} · {d.clockZoneZh}
                </td>
                <td className="px-3 py-2 text-ds-ink">{isZh ? DEFECT_KIND_LABELS[d.kind].zh : DEFECT_KIND_LABELS[d.kind].en}</td>
                <td className="px-3 py-2 font-mono text-ds-ink">{d.metricSummaryZh}</td>
                <td className="px-3 py-2">
                  <span
                    className={`inline-flex rounded px-2 py-0.5 text-[10.5px] font-semibold ${
                      d.severity === 'grade_4'
                        ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                        : d.severity === 'grade_3'
                          ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                          : 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300'
                    }`}
                  >
                    {d.severityLabelZh}
                  </span>
                </td>
                <td className="px-3 py-2 text-[11.5px] text-ds-muted">{d.recommendedActionZh}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p data-testid="ruijian-disclaimer" className="text-[11px] text-ds-muted">
        {inspection.disclaimer}
      </p>
    </section>
  )
}
