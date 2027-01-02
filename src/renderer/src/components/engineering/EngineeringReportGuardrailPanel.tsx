import { useCallback, useEffect, useState, type ReactElement } from 'react'
import { AlertTriangle, CheckCircle2, FileCheck2, FileEdit, Plus, RefreshCw, Scale, ShieldAlert, ShieldCheck } from 'lucide-react'
import type {
  EngineeringReportStateV1,
  GuardrailViolationKindV1,
  ReportConflictRecordV1,
  ReportHostStatusV1
} from '../../../../../kun/src/contracts/engineering-report-host'

export interface EngineeringReportGuardrailPanelProps {
  projectId: string
  projectName?: string
  runtimeReady: boolean
  locale?: string
  request: <T>(path: string, method?: string, body?: unknown) => Promise<T>
  onStateChanged?: (state: EngineeringReportStateV1) => void
}

const STATUS_META: Record<
  ReportHostStatusV1,
  { zh: string; en: string; tone: string }
> = {
  draft: {
    zh: '草稿校验中',
    en: 'Draft',
    tone: 'bg-ds-subtle text-ds-ink'
  },
  conflict_pending: {
    zh: '数值冲突待裁决',
    en: 'Conflict Pending',
    tone: 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
  },
  guarded: {
    zh: '4 层硬护栏已通过',
    en: 'Guardrails Passed',
    tone: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300'
  },
  review_pending: {
    zh: '待独立复核',
    en: 'Review Pending',
    tone: 'bg-sky-500/15 text-sky-800 dark:text-sky-300'
  },
  reviewed: {
    zh: '已独立复核',
    en: 'Reviewed',
    tone: 'bg-indigo-500/15 text-indigo-800 dark:text-indigo-300'
  },
  finalized: {
    zh: '已定稿归档',
    en: 'Finalized',
    tone: 'bg-emerald-600/20 text-emerald-900 dark:text-emerald-200'
  }
}

const VIOLATION_LABEL: Record<GuardrailViolationKindV1, { zh: string; en: string }> = {
  UNGROUNDED_NUMBER: { zh: '无溯源/冲突数值', en: 'Ungrounded Number' },
  FORBIDDEN_COMPLIANCE_WORD: { zh: '违规合规承诺', en: 'Forbidden Compliance Claim' },
  LAZY_VAGUE_PHRASE: { zh: '占位/敷衍表述', en: 'Lazy Placeholder' },
  UNVERIFIED_CITATION: { zh: '废止或未核验规范', en: 'Unverified Citation' }
}

export function EngineeringReportGuardrailPanel({
  projectId,
  projectName,
  runtimeReady,
  locale = 'zh-CN',
  request,
  onStateChanged
}: EngineeringReportGuardrailPanelProps): ReactElement | null {
  const zh = locale.startsWith('zh')
  const [reports, setReports] = useState<EngineeringReportStateV1[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [creating, setCreating] = useState(false)
  const [submittingNarrative, setSubmittingNarrative] = useState(false)
  const [composerOpen, setComposerOpen] = useState(false)
  const [narrativeDraft, setNarrativeDraft] = useState('')
  const [reviewing, setReviewing] = useState(false)
  const [busyConflictId, setBusyConflictId] = useState<string | null>(null)
  const [draftNoteTarget, setDraftNoteTarget] = useState<string | null>(null)
  const [draftNote, setDraftNote] = useState('')
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const refresh = useCallback(async (): Promise<void> => {
    if (!runtimeReady || !projectId) return
    setLoading(true)
    setErrorMsg(null)
    try {
      const res = await request<{ reports?: EngineeringReportStateV1[] }>(
        `/v1/engineering/reports/host?projectId=${encodeURIComponent(projectId)}`,
        'GET'
      )
      const list = Array.isArray(res?.reports) ? res.reports : []
      setReports(list)
      setSelectedId((prev) => (prev && list.some((r) => r.reportId === prev) ? prev : list[0]?.reportId ?? null))
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : (zh ? '读取报告护栏状态失败' : 'Failed to load report host state'))
    } finally {
      setLoading(false)
    }
  }, [projectId, request, runtimeReady, zh])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    const onUpdated = (event: Event): void => {
      const detail = (event as CustomEvent<{ projectId?: string; reportId?: string }>).detail
      if (detail?.projectId && detail.projectId !== projectId) return
      if (detail?.reportId) setSelectedId(detail.reportId)
      void refresh()
    }
    window.addEventListener('workwise:report-host-updated', onUpdated)
    return () => window.removeEventListener('workwise:report-host-updated', onUpdated)
  }, [projectId, refresh])

  const activeReport = reports.find((r) => r.reportId === selectedId) ?? reports[0] ?? null

  const activeReportId = activeReport?.reportId ?? null
  const activeReportRevision = activeReport?.revision ?? 0
  const activeReportStatus = activeReport?.status ?? null
  const activeReportNarrative = activeReport?.narrativeMarkdown ?? ''

  useEffect(() => {
    if (!activeReportId) return
    setNarrativeDraft(activeReportNarrative)
    if (activeReportStatus === 'draft' && !activeReportNarrative) {
      setComposerOpen(true)
    }
  }, [activeReportId, activeReportRevision, activeReportStatus, activeReportNarrative])

  const handleCreateReportHost = async (): Promise<void> => {
    if (!runtimeReady || !projectId || creating) return
    setCreating(true)
    setErrorMsg(null)
    try {
      const title = zh
        ? `${projectName ? `${projectName} · ` : ''}工程监测确定性护栏报告`
        : `${projectName ? `${projectName} · ` : ''}Guarded Engineering Report`
      const res = await request<{ report: EngineeringReportStateV1 }>('/v1/engineering/reports/host', 'POST', {
        projectId,
        title,
        groundedFields: []
      })
      if (res?.report) {
        setReports((prev) => [res.report, ...prev.filter((item) => item.reportId !== res.report.reportId)])
        setSelectedId(res.report.reportId)
        setNarrativeDraft('')
        setComposerOpen(true)
        onStateChanged?.(res.report)
      }
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : (zh ? '创建报告护栏宿主失败' : 'Failed to create report host'))
    } finally {
      setCreating(false)
    }
  }

  const handleSubmitNarrative = async (report: EngineeringReportStateV1): Promise<void> => {
    const trimmed = narrativeDraft.trim()
    if (!trimmed) {
      setErrorMsg(zh ? '请先输入或粘贴报告正文后再执行 4 层硬护栏核验。' : 'Please enter report narrative before running guardrail check.')
      return
    }
    setSubmittingNarrative(true)
    setErrorMsg(null)
    try {
      const res = await request<{ report?: EngineeringReportStateV1; state?: EngineeringReportStateV1 }>(
        `/v1/engineering/reports/host/${encodeURIComponent(report.reportId)}/submit-narrative`,
        'POST',
        {
          expectedRevision: report.revision,
          narrativeMarkdown: trimmed
        }
      )
      const next = res?.report ?? res?.state
      if (next) {
        setReports((prev) => prev.map((item) => (item.reportId === next.reportId ? next : item)))
        setComposerOpen(false)
        onStateChanged?.(next)
      }
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : (zh ? '正文提交与护栏校验失败' : 'Narrative submission failed'))
    } finally {
      setSubmittingNarrative(false)
    }
  }

  const handleResolveConflict = async (
    report: EngineeringReportStateV1,
    conflict: ReportConflictRecordV1,
    choice: 'computed' | 'drafted'
  ): Promise<void> => {
    if (choice === 'drafted' && draftNote.trim().length < 4) {
      setErrorMsg(zh ? '保留草稿值必须填写至少 4 字的工程复核说明。' : 'Please provide at least 4 characters of engineering rationale.')
      return
    }
    setBusyConflictId(conflict.id)
    setErrorMsg(null)
    try {
      const res = await request<{ report: EngineeringReportStateV1 }>(
        `/v1/engineering/reports/host/${encodeURIComponent(report.reportId)}/conflicts/${encodeURIComponent(conflict.id)}/resolve`,
        'POST',
        {
          expectedRevision: report.revision,
          choice,
          ...(choice === 'drafted' ? { resolutionNote: draftNote.trim() } : {})
        }
      )
      if (res?.report) {
        setReports((prev) => prev.map((item) => (item.reportId === res.report.reportId ? res.report : item)))
        setDraftNoteTarget(null)
        setDraftNote('')
        onStateChanged?.(res.report)
      }
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : (zh ? '冲突裁决失败' : 'Conflict resolution failed'))
    } finally {
      setBusyConflictId(null)
    }
  }

  const handleRunIsolatedReview = async (report: EngineeringReportStateV1): Promise<void> => {
    setReviewing(true)
    setErrorMsg(null)
    try {
      const res = await request<{ report: EngineeringReportStateV1 }>(
        `/v1/engineering/reports/host/${encodeURIComponent(report.reportId)}/isolated-review`,
        'POST',
        { expectedRevision: report.revision }
      )
      if (res?.report) {
        setReports((prev) => prev.map((item) => (item.reportId === res.report.reportId ? res.report : item)))
        onStateChanged?.(res.report)
      }
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : (zh ? '独立复核执行失败' : 'Isolated review failed'))
    } finally {
      setReviewing(false)
    }
  }

  if (!runtimeReady) {
    return null
  }

  const openConflicts = activeReport?.conflicts.filter((c) => c.status === 'open') ?? []
  const violations = activeReport?.lastGuardrailReport?.violations ?? []
  const statusMeta = activeReport ? STATUS_META[activeReport.status] : null

  return (
    <section
      data-testid="engineering-report-guardrail-panel"
      aria-label={zh ? '工程报告确定性护栏与冲突裁决' : 'Engineering Report Guardrails & Conflict Resolution'}
      className="rounded-xl border border-ds-border bg-ds-card p-4 text-[12px] text-ds-ink"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {activeReport?.lastGuardrailReport?.passed ? (
            <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          ) : (
            <ShieldAlert className="h-4 w-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
          )}
          <span className="font-semibold">
            {zh ? '工程报告确定性宿主与 4 层硬护栏' : 'Deterministic Report Host & 4-Layer Guardrails'}
          </span>
          {activeReport && statusMeta ? (
            <span
              data-testid="report-host-status-badge"
              className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${statusMeta.tone}`}
            >
              {zh ? statusMeta.zh : statusMeta.en} · r{activeReport.revision}
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {activeReport ? (
            <button
              type="button"
              data-testid="report-host-toggle-composer-btn"
              onClick={() => setComposerOpen((v) => !v)}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-ds-border bg-ds-main px-2.5 text-[11px] font-medium text-ds-ink transition hover:bg-ds-hover"
            >
              <FileEdit className="h-3 w-3" aria-hidden="true" />
              <span>{composerOpen ? (zh ? '收起正文核验' : 'Hide Editor') : (zh ? '提交/修订正文核验' : 'Edit & Verify Narrative')}</span>
            </button>
          ) : (
            <button
              type="button"
              data-testid="report-host-create-btn"
              disabled={creating || loading}
              onClick={() => void handleCreateReportHost()}
              className="inline-flex h-7 items-center gap-1 rounded-md bg-accent px-2.5 text-[11px] font-medium text-white transition hover:brightness-105 disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{creating ? (zh ? '创建中…' : 'Creating…') : (zh ? '新建确定性护栏报告' : 'Create Guarded Report')}</span>
            </button>
          )}
          {activeReport && (activeReport.status === 'guarded' || activeReport.status === 'review_pending') ? (
            <button
              type="button"
              data-testid="report-host-isolated-review-btn"
              disabled={reviewing || loading}
              onClick={() => void handleRunIsolatedReview(activeReport)}
              className="inline-flex h-7 items-center gap-1 rounded-md bg-indigo-600 px-2.5 text-[11px] font-medium text-white transition hover:bg-indigo-700 disabled:opacity-50"
            >
              <FileCheck2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{reviewing ? (zh ? '独立复核中…' : 'Reviewing…') : (zh ? '发起独立复核（编审分离）' : 'Run Isolated Review')}</span>
            </button>
          ) : null}
          <button
            type="button"
            data-testid="report-host-refresh-btn"
            disabled={loading}
            onClick={() => void refresh()}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-ds-border bg-ds-main px-2 text-[11px] text-ds-muted transition hover:text-ds-ink disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>{zh ? '刷新状态' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      {!activeReport && !loading ? (
        <div
          data-testid="report-host-empty-state"
          className="mt-2.5 rounded-lg border border-dashed border-ds-border-muted bg-ds-subtle/60 px-3.5 py-3 text-[11.5px] leading-relaxed text-ds-muted"
        >
          {zh
            ? '当前任务尚未建立确定性护栏报告。可点击右上角「新建确定性护栏报告」直接粘贴正文执行 4 层硬护栏与编审分离独立复核，或在「03 结果与曲线 → 高级时序 → 岩土力学反演」中一键同步确定性计算溯源字段。'
            : 'No guarded report host initialized for this project yet. Click "Create Guarded Report" to verify a narrative directly, or sync deterministic geotech results from Stage 03.'}
        </div>
      ) : null}

      {errorMsg ? (
        <div role="alert" className="mt-2 rounded-lg border border-red-300/60 bg-red-500/10 px-2.5 py-1.5 text-[11.5px] text-red-700 dark:text-red-300">
          {errorMsg}
        </div>
      ) : null}

      {activeReport ? (
        <div className="mt-2.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-ds-muted">
            <span className="font-medium text-ds-ink">{activeReport.title}</span>
            <span>
              {zh
                ? `溯源字段 ${activeReport.groundedFields.length} 项 · 未决冲突 ${openConflicts.length} 项 · 拦截告警 ${activeReport.lastGuardrailReport?.blockingCount ?? 0} 项`
                : `${activeReport.groundedFields.length} grounded · ${openConflicts.length} open conflicts · ${activeReport.lastGuardrailReport?.blockingCount ?? 0} blocking`}
            </span>
          </div>

          {activeReport.groundedFields.length > 0 ? (
            <details data-testid="report-host-grounded-fields" className="rounded-lg border border-ds-border-muted bg-ds-subtle/50 px-3 py-2">
              <summary className="cursor-pointer select-none text-[11.5px] font-medium text-ds-ink">
                {zh
                  ? `查看已锁定溯源计算字段（${activeReport.groundedFields.length} 项 · 自动比对防幻觉）`
                  : `Inspect ${activeReport.groundedFields.length} grounded deterministic fields`}
              </summary>
              <div className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                {activeReport.groundedFields.map((field) => (
                  <div key={field.fieldKey} className="rounded-md border border-ds-border-muted bg-ds-card px-2.5 py-1.5">
                    <div className="truncate text-[10.5px] text-ds-muted">{field.label}</div>
                    <div className="mt-0.5 font-mono text-[12px] font-semibold text-ds-ink">
                      {field.computedValue}
                      {field.unit ? ` ${field.unit}` : ''}
                    </div>
                    <div className="truncate font-mono text-[10px] text-ds-faint">{field.sourceRef}</div>
                  </div>
                ))}
              </div>
            </details>
          ) : null}

          {composerOpen ? (
            <div data-testid="report-host-narrative-composer" className="space-y-2 rounded-lg border border-ds-border-muted bg-ds-main p-3">
              <label className="block text-[11.5px] font-medium text-ds-ink" htmlFor={`report-host-textarea-${activeReport.reportId}`}>
                {zh ? '报告正文草稿（提交后自动执行 4 层硬护栏与溯源数值比对）' : 'Report Narrative Draft (4-layer guardrail verification)'}
              </label>
              <textarea
                id={`report-host-textarea-${activeReport.reportId}`}
                data-testid="report-host-narrative-input"
                rows={4}
                value={narrativeDraft}
                onChange={(e) => setNarrativeDraft(e.target.value)}
                placeholder={
                  zh
                    ? '在此编写或粘贴监测报告结论段（例如：依据 JGJ 120-2012，坑底抗隆起安全系数 Ks=2.94，承压水抗突涌安全系数 Kw=1.45，结论满足要求。AI 工程辅助仅供参考，不替代法定签章。）'
                    : 'Paste or draft report narrative for 4-layer deterministic guardrail verification...'
                }
                className="w-full rounded-lg border border-ds-border bg-ds-card p-2.5 text-[12px] leading-relaxed text-ds-ink outline-none focus:border-accent"
              />
              <div className="flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  data-testid="report-host-submit-narrative-btn"
                  disabled={submittingNarrative || !narrativeDraft.trim()}
                  onClick={() => void handleSubmitNarrative(activeReport)}
                  className="inline-flex h-7 items-center gap-1.5 rounded-md bg-accent px-3 text-[11.5px] font-medium text-white transition hover:brightness-105 disabled:opacity-50"
                >
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{submittingNarrative ? (zh ? '核验中…' : 'Verifying…') : (zh ? '提交正文并执行 4 层硬护栏校验' : 'Submit & Run Guardrails')}</span>
                </button>
              </div>
            </div>
          ) : null}

          {openConflicts.length > 0 ? (
            <div data-testid="report-host-conflicts-list" className="space-y-2">
              {openConflicts.map((conflict) => {
                const isBusy = busyConflictId === conflict.id
                const showRationale = draftNoteTarget === conflict.id
                return (
                  <div
                    key={conflict.id}
                    data-testid={`report-conflict-${conflict.id}`}
                    className="rounded-lg border border-amber-500/35 bg-amber-500/5 p-3"
                  >
                    <div className="flex items-center gap-1.5 text-[12px] font-semibold text-amber-900 dark:text-amber-200">
                      <Scale className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>
                        {zh ? `数值冲突：${conflict.label}` : `Numeric Conflict: ${conflict.label}`}
                        {conflict.lineNumber ? `（第 ${conflict.lineNumber} 行）` : ''}
                      </span>
                    </div>
                    <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div className="rounded-md border border-emerald-500/30 bg-ds-main p-2">
                        <div className="text-[10.5px] font-medium text-emerald-700 dark:text-emerald-300">
                          {zh ? '确定性计算 / 实测值（推荐）' : 'Deterministic Computed Value'}
                        </div>
                        <div className="mt-0.5 font-mono text-[14px] font-semibold text-ds-ink">
                          {conflict.computedValue}
                          {conflict.unit ? ` ${conflict.unit}` : ''}
                        </div>
                        <div className="mt-0.5 truncate text-[10.5px] text-ds-muted">{conflict.computedSourceRef}</div>
                      </div>
                      <div className="rounded-md border border-amber-500/30 bg-ds-main p-2">
                        <div className="text-[10.5px] font-medium text-amber-700 dark:text-amber-300">
                          {zh ? '当前草稿叙述值' : 'Drafted Narrative Value'}
                        </div>
                        <div className="mt-0.5 font-mono text-[14px] font-semibold text-ds-ink">
                          {conflict.draftedValue}
                          {conflict.unit ? ` ${conflict.unit}` : ''}
                        </div>
                        <div className="mt-0.5 truncate text-[10.5px] text-ds-muted">{conflict.draftedExcerpt}</div>
                      </div>
                    </div>
                    <div className="mt-2.5 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        data-testid={`report-conflict-use-computed-${conflict.id}`}
                        disabled={isBusy}
                        onClick={() => void handleResolveConflict(activeReport, conflict, 'computed')}
                        className="inline-flex h-7 items-center gap-1 rounded-md bg-emerald-600 px-2.5 text-[11px] font-medium text-white transition hover:bg-emerald-700 disabled:opacity-50"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{zh ? '采纳计算值并自动修正正文' : 'Adopt Computed Value'}</span>
                      </button>
                      <button
                        type="button"
                        data-testid={`report-conflict-open-drafted-${conflict.id}`}
                        disabled={isBusy}
                        onClick={() => {
                          setDraftNoteTarget(showRationale ? null : conflict.id)
                          setDraftNote('')
                        }}
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-ds-border bg-ds-card px-2.5 text-[11px] font-medium text-ds-ink transition hover:bg-ds-hover disabled:opacity-50"
                      >
                        <span>{zh ? '保留草稿值（填工程依据）' : 'Keep Drafted Value'}</span>
                      </button>
                    </div>
                    {showRationale ? (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          data-testid={`report-conflict-note-${conflict.id}`}
                          value={draftNote}
                          onChange={(e) => setDraftNote(e.target.value)}
                          placeholder={zh ? '请输入现场复测或人工修订依据（至少 4 字）' : 'Enter engineering rationale (min 4 chars)'}
                          className="h-7 min-w-[220px] flex-1 rounded-md border border-ds-border bg-ds-main px-2 text-[11.5px] text-ds-ink"
                        />
                        <button
                          type="button"
                          data-testid={`report-conflict-confirm-drafted-${conflict.id}`}
                          disabled={isBusy || draftNote.trim().length < 4}
                          onClick={() => void handleResolveConflict(activeReport, conflict, 'drafted')}
                          className="inline-flex h-7 items-center rounded-md bg-amber-600 px-2.5 text-[11px] font-medium text-white transition hover:bg-amber-700 disabled:opacity-50"
                        >
                          {zh ? '确认保留草稿值' : 'Confirm Drafted'}
                        </button>
                      </div>
                    ) : null}
                  </div>
                )
              })}
            </div>
          ) : null}

          {violations.length > 0 ? (
            <details data-testid="report-host-violations-disclosure" className="rounded-lg border border-ds-border-muted bg-ds-main px-3 py-2">
              <summary className="cursor-pointer select-none text-[11.5px] font-medium text-ds-ink">
                <span className="inline-flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                  {zh ? `查看全部 ${violations.length} 条护栏核查明细` : `Inspect all ${violations.length} guardrail findings`}
                </span>
              </summary>
              <ul className="mt-2 space-y-1.5 border-t border-ds-border-muted pt-2">
                {violations.map((v) => (
                  <li key={v.id} className="rounded-md bg-ds-card px-2.5 py-1.5 text-[11.5px]">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded bg-red-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-red-700 dark:text-red-300">
                        {zh ? VIOLATION_LABEL[v.kind].zh : VIOLATION_LABEL[v.kind].en}
                      </span>
                      <code className="rounded bg-ds-subtle px-1 py-0.5 font-mono text-[10.5px]">{v.matchedText}</code>
                      {v.lineNumber ? <span className="text-[10.5px] text-ds-muted">L{v.lineNumber}</span> : null}
                    </div>
                    <p className="mt-1 text-ds-ink">{v.message}</p>
                    {v.suggestion ? <p className="mt-0.5 text-[11px] text-ds-muted">{v.suggestion}</p> : null}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}

          {activeReport.reviewSummary ? (
            <div data-testid="report-host-review-summary" className="rounded-lg border border-indigo-500/25 bg-indigo-500/5 px-3 py-2 text-[11.5px]">
              <div className="flex flex-wrap items-center gap-1.5 font-semibold text-indigo-800 dark:text-indigo-200">
                <FileCheck2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {zh ? '独立复核摘要（编审分离）' : 'Isolated Reviewer Summary'} · {activeReport.reviewSummary.verdict}
                </span>
                {activeReport.reviewSummary.isolatedContextVerified ? (
                  <span className="rounded bg-indigo-600/15 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 dark:text-indigo-300">
                    {zh ? '上下文物理隔离已验证' : 'Isolated Context Verified'}
                  </span>
                ) : null}
              </div>
              <p className="mt-1 text-ds-ink">{activeReport.reviewSummary.summary}</p>
              {activeReport.reviewSummary.findings.length > 0 ? (
                <ul className="mt-1.5 space-y-1 border-t border-indigo-500/15 pt-1.5">
                  {activeReport.reviewSummary.findings.map((finding) => (
                    <li key={finding.id} className="text-[11px] text-ds-ink">
                      <span className="font-semibold">[{finding.severity}]</span> {finding.title}
                      {finding.suggestion ? <span className="text-ds-muted"> — {finding.suggestion}</span> : null}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}

          <p className="text-[10.5px] leading-relaxed text-ds-muted">{activeReport.disclaimerText}</p>
        </div>
      ) : null}
    </section>
  )
}
