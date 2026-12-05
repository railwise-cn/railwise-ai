import { useEffect, useMemo, useState, type ReactElement } from 'react'
import { CheckCircle2, RefreshCw, SlidersHorizontal } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import { surveyRuntimeErrorText } from './survey-diagnostic-text'

export type RemappableMonitoringDataset = {
  id: string
  name: string
  revision: number
  observationCount: number
  fieldMapping: {
    pointId?: string
    observedAt?: string
    value?: string
    periodDelta?: string
    initialValue?: string
    cumulative?: string
    rate?: string
    controlThreshold?: string
    unit?: string
    sensorType?: string
  }
  unknownColumns: string[]
  findings: Array<{ code: string; severity: string; message: string }>
}

type Props = {
  dataset: RemappableMonitoringDataset
  projectRevision: number
  projectUnit: string
  disabled?: boolean
  defaultExpanded?: boolean
  onRemapped: () => Promise<void> | void
}

export function MonitoringFieldMappingBar({
  dataset,
  projectRevision,
  projectUnit,
  disabled = false,
  defaultExpanded = false,
  onRemapped
}: Props): ReactElement {
  const { i18n } = useTranslation('common')
  const isZh = i18n.language.startsWith('zh')
  const hasUnitConflict = dataset.findings.some((finding) => finding.code === 'unit_conflict')
  const needsAttention =
    dataset.observationCount === 0 ||
    dataset.findings.some((finding) => finding.severity === 'blocking') ||
    hasUnitConflict

  const [expanded, setExpanded] = useState(defaultExpanded || needsAttention)
  const [pointIdCol, setPointIdCol] = useState(dataset.fieldMapping.pointId ?? '')
  const [valueCol, setValueCol] = useState(dataset.fieldMapping.value ?? '')
  const [periodDeltaCol, setPeriodDeltaCol] = useState(dataset.fieldMapping.periodDelta ?? '')
  const [initialValueCol, setInitialValueCol] = useState(dataset.fieldMapping.initialValue ?? '')
  const [cumulativeCol, setCumulativeCol] = useState(dataset.fieldMapping.cumulative ?? '')
  const [rateCol, setRateCol] = useState(dataset.fieldMapping.rate ?? '')
  const [controlThresholdCol, setControlThresholdCol] = useState(dataset.fieldMapping.controlThreshold ?? '')
  const [observedAtCol, setObservedAtCol] = useState(dataset.fieldMapping.observedAt ?? '')
  const [unitCol, setUnitCol] = useState(dataset.fieldMapping.unit ?? '')
  const [sensorTypeCol, setSensorTypeCol] = useState(dataset.fieldMapping.sensorType ?? '')
  const [syncProjectUnit, setSyncProjectUnit] = useState(hasUnitConflict)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setPointIdCol(dataset.fieldMapping.pointId ?? '')
    setValueCol(dataset.fieldMapping.value ?? '')
    setPeriodDeltaCol(dataset.fieldMapping.periodDelta ?? '')
    setInitialValueCol(dataset.fieldMapping.initialValue ?? '')
    setCumulativeCol(dataset.fieldMapping.cumulative ?? '')
    setRateCol(dataset.fieldMapping.rate ?? '')
    setControlThresholdCol(dataset.fieldMapping.controlThreshold ?? '')
    setObservedAtCol(dataset.fieldMapping.observedAt ?? '')
    setUnitCol(dataset.fieldMapping.unit ?? '')
    setSensorTypeCol(dataset.fieldMapping.sensorType ?? '')
    setSyncProjectUnit(dataset.findings.some((finding) => finding.code === 'unit_conflict'))
    setError(null)
  }, [dataset.id, dataset.revision, dataset.fieldMapping, dataset.findings])

  const allColumns = useMemo(() => {
    const mapped = [
      dataset.fieldMapping.pointId,
      dataset.fieldMapping.observedAt,
      dataset.fieldMapping.value,
      dataset.fieldMapping.periodDelta,
      dataset.fieldMapping.initialValue,
      dataset.fieldMapping.cumulative,
      dataset.fieldMapping.rate,
      dataset.fieldMapping.controlThreshold,
      dataset.fieldMapping.unit,
      dataset.fieldMapping.sensorType
    ].filter((col): col is string => Boolean(col && col.trim()))
    return [...new Set([...mapped, ...dataset.unknownColumns])]
  }, [dataset.fieldMapping, dataset.unknownColumns])

  const canSubmit = !disabled && !submitting && Boolean(pointIdCol && valueCol)

  const submitRemap = async (overrideSyncUnit?: boolean): Promise<void> => {
    if (!canSubmit && overrideSyncUnit === undefined) return
    setSubmitting(true)
    setError(null)
    try {
      const response = await rendererRuntimeClient.runtimeRequest(
        `/v1/engineering/datasets/${encodeURIComponent(dataset.id)}/remap`,
        'POST',
        JSON.stringify({
          expectedRevision: dataset.revision || projectRevision,
          fieldMapping: {
            ...(pointIdCol ? { point: pointIdCol } : {}),
            ...(valueCol ? { value: valueCol } : {}),
            ...(periodDeltaCol ? { periodDelta: periodDeltaCol } : {}),
            ...(initialValueCol ? { initialValue: initialValueCol } : {}),
            ...(cumulativeCol ? { cumulative: cumulativeCol } : {}),
            ...(rateCol ? { rate: rateCol } : {}),
            ...(controlThresholdCol ? { controlThreshold: controlThresholdCol } : {}),
            ...(observedAtCol ? { timestamp: observedAtCol } : {}),
            ...(unitCol ? { unit: unitCol } : {}),
            ...(sensorTypeCol ? { monitoringItem: sensorTypeCol } : {})
          },
          syncProjectUnit: overrideSyncUnit ?? syncProjectUnit,
          idempotencyKey: `dataset-remap-${dataset.id}-${Date.now()}`
        })
      )
      if (!response.ok) {
        throw new Error(surveyRuntimeErrorText(response.body || `HTTP ${response.status}`, i18n.language))
      }
      await onRemapped()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  const selectClass =
    'h-8 w-full rounded-md border border-ds-border bg-ds-card px-2 text-[11.5px] text-ds-ink outline-none focus:border-accent'

  return (
    <div
      className="rounded-lg border border-ds-border-muted bg-ds-main/70 p-3"
      data-testid="monitoring-field-mapping-bar"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
          <SlidersHorizontal className="h-3.5 w-3.5 text-accent" />
          <span className="font-semibold text-ds-ink">
            {isZh ? '表格列映射与单位对齐' : 'Column Mapping & Unit Sync'}
          </span>
          <span className="text-ds-muted">
            {isZh
              ? `测点列: ${dataset.fieldMapping.pointId || '未识别'} · 数值列: ${dataset.fieldMapping.value || '未识别'} · 时间列: ${dataset.fieldMapping.observedAt || '表头/单期自动提取'}`
              : `Point: ${dataset.fieldMapping.pointId || 'unmapped'} · Value: ${dataset.fieldMapping.value || 'unmapped'} · Time: ${dataset.fieldMapping.observedAt || 'auto'}`}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {hasUnitConflict && pointIdCol && valueCol ? (
            <button
              type="button"
              disabled={disabled || submitting}
              onClick={() => void submitRemap(true)}
              data-testid="monitoring-quick-sync-unit"
              className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-amber-600 px-2.5 text-[11px] font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
            >
              <CheckCircle2 className="h-3 w-3" />
              {isZh ? `一键对齐表格单位（当前项目: ${projectUnit}）` : `Sync project unit (currently ${projectUnit})`}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="shrink-0 whitespace-nowrap rounded border border-ds-border bg-ds-card px-2.5 py-1 text-[11px] font-medium text-ds-muted hover:bg-ds-hover hover:text-ds-ink"
          >
            {expanded ? (isZh ? '收起列设置' : 'Hide mapping') : isZh ? '调整列映射' : 'Edit mapping'}
          </button>
        </div>
      </div>

      {expanded ? (
        <div className="mt-3 space-y-3 border-t border-ds-border-muted pt-3">
          {allColumns.length === 0 ? (
            <p className="text-[11px] text-ds-muted">
              {isZh ? '未检测到可用表头列，请检查工作表是否为空。' : 'No table columns detected in this dataset.'}
            </p>
          ) : (
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              <label className="space-y-1 text-[11px] text-ds-muted">
                <span>{isZh ? '测点编号列 *' : 'Point ID column *'}</span>
                <select value={pointIdCol} onChange={(e) => setPointIdCol(e.target.value)} className={selectClass}>
                  <option value="">{isZh ? '请选择列…' : 'Select…'}</option>
                  {allColumns.map((col) => (
                    <option key={col} value={col}>
                      {col}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-[11px] text-ds-muted">
                <span>{isZh ? '观测值列 *' : 'Observed value column *'}</span>
                <select value={valueCol} onChange={(e) => setValueCol(e.target.value)} className={selectClass}>
                  <option value="">{isZh ? '请选择列…' : 'Select…'}</option>
                  {allColumns.map((col) => (
                    <option key={col} value={col}>
                      {col}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-[11px] text-ds-muted">
                <span>{isZh ? '本次变化量列（可选）' : 'Period delta column (optional)'}</span>
                <select
                  aria-label={isZh ? '本次变化量列' : 'Period delta column'}
                  value={periodDeltaCol}
                  onChange={(e) => setPeriodDeltaCol(e.target.value)}
                  className={selectClass}
                >
                  <option value="">{isZh ? '由相邻两期自动差分' : 'Derive from adjacent epochs'}</option>
                  {allColumns.map((col) => (
                    <option key={col} value={col}>
                      {col}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-[11px] text-ds-muted">
                <span>{isZh ? '初始值列（可选）' : 'Initial baseline column (optional)'}</span>
                <select
                  aria-label={isZh ? '初始值列' : 'Initial baseline column'}
                  value={initialValueCol}
                  onChange={(e) => setInitialValueCol(e.target.value)}
                  className={selectClass}
                >
                  <option value="">{isZh ? '默认取首期观测值' : 'Default to first epoch'}</option>
                  {allColumns.map((col) => (
                    <option key={col} value={col}>
                      {col}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-[11px] text-ds-muted">
                <span>{isZh ? '累计变化量列（可选）' : 'Cumulative change column (optional)'}</span>
                <select value={cumulativeCol} onChange={(e) => setCumulativeCol(e.target.value)} className={selectClass}>
                  <option value="">{isZh ? '由多期观测自动推算' : 'Derive across epochs'}</option>
                  {allColumns.map((col) => (
                    <option key={col} value={col}>
                      {col}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-[11px] text-ds-muted">
                <span>{isZh ? '变化速率列（可选）' : 'Change rate column (optional)'}</span>
                <select value={rateCol} onChange={(e) => setRateCol(e.target.value)} className={selectClass}>
                  <option value="">{isZh ? '由相邻期次自动计算' : 'Derive from epochs'}</option>
                  {allColumns.map((col) => (
                    <option key={col} value={col}>
                      {col}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-[11px] text-ds-muted">
                <span>{isZh ? '观测时间列（单期表可留空）' : 'Timestamp column (optional)'}</span>
                <select value={observedAtCol} onChange={(e) => setObservedAtCol(e.target.value)} className={selectClass}>
                  <option value="">{isZh ? '表头/文件名日期自动提取' : 'Auto-detect from sheet/file'}</option>
                  {allColumns.map((col) => (
                    <option key={col} value={col}>
                      {col}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-[11px] text-ds-muted">
                <span>{isZh ? '单位列（可选，支持表头单位）' : 'Unit column (optional)'}</span>
                <select value={unitCol} onChange={(e) => setUnitCol(e.target.value)} className={selectClass}>
                  <option value="">{isZh ? '从列名括号或项目单位自动识别' : 'Auto-detect from header/project'}</option>
                  {allColumns.map((col) => (
                    <option key={col} value={col}>
                      {col}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-[11px] text-ds-muted">
                <span>{isZh ? '监测项目/传感器列（可选）' : 'Sensor/type column (optional)'}</span>
                <select value={sensorTypeCol} onChange={(e) => setSensorTypeCol(e.target.value)} className={selectClass}>
                  <option value="">{isZh ? '不映射' : 'None'}</option>
                  {allColumns.map((col) => (
                    <option key={col} value={col}>
                      {col}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-[11px] text-ds-muted">
                <span>{isZh ? '控制阈值列（可选）' : 'Control threshold column (optional)'}</span>
                <select value={controlThresholdCol} onChange={(e) => setControlThresholdCol(e.target.value)} className={selectClass}>
                  <option value="">{isZh ? '使用项目统一阈值' : 'Use project thresholds'}</option>
                  {allColumns.map((col) => (
                    <option key={col} value={col}>
                      {col}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="inline-flex items-center gap-2 text-[11.5px] text-ds-ink">
              <input
                type="checkbox"
                checked={syncProjectUnit}
                onChange={(e) => setSyncProjectUnit(e.target.checked)}
              />
              <span>
                {isZh
                  ? `若表格单位（如 mm）与项目默认单位（${projectUnit}）不一致，自动同步项目单位`
                  : `Sync project default unit (${projectUnit}) to match dataset unit`}
              </span>
            </label>
            <button
              type="button"
              disabled={!canSubmit}
              onClick={() => void submitRemap()}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-accent px-3 text-[11.5px] font-semibold text-white hover:brightness-95 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${submitting ? 'animate-spin' : ''}`} />
              {isZh ? '应用列映射并重新校核' : 'Apply Mapping & Revalidate'}
            </button>
          </div>
          {error ? (
            <p role="alert" className="text-[11px] text-red-600 dark:text-red-300">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
