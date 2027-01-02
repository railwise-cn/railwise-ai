import { useEffect, useMemo, useState, type ReactElement } from 'react'
import {
  CheckCircle2,
  Code2,
  Download,
  Layers,
  PenTool,
  Plus,
  RotateCcw,
  ShieldCheck
} from 'lucide-react'
import { AccessibleSelect, type AccessibleSelectOption } from '../ui/AccessibleSelect'
import { saveGeneratedWorkspaceFileAs } from '../../lib/generated-file-actions'
import {
  buildStandardPresetPlacements,
  CAD_STANDARD_NODE_LIBRARY,
  expandStandardCadNode,
  type CadNodePlacement,
  type CadPresetTemplateId,
  type CadStandardNodeType
} from '../../../../../kun/src/cad/standard-cad-nodes'
import { buildCadPreviewSvg, buildDxfDocument } from '../../../../../kun/src/cad/dxf-writer'

type CadBackendOption = 'dxf-offline' | 'windows-com-script'
type CadComHostOption = 'AutoCAD' | 'ZWCAD'

export type CadPlanSnapshot = {
  planId: string
  undoGroupId: string
  previewToken: string
  planDigestSha256: string
  expiresAt: string
  title: string
  backend: CadBackendOption
  comHostApp: CadComHostOption
  targetFileName: string
  entityCount: number
  layers: string[]
  svgPreview: string
  dxfByteLength: number
  comScriptPreview?: string
  disclaimer: string
}

export type CadUndoGroupItem = {
  undoGroupId: string
  planId: string
  title: string
  backend: CadBackendOption
  comHostApp: CadComHostOption
  entityCount: number
  appliedAt: string
  status: 'applied' | 'rolled_back'
  rolledBackAt?: string
  writtenFilePath?: string
  writtenScriptPath?: string
}

export interface SafeCadWorkbenchPanelProps {
  projectName: string
  workspaceRoot?: string
  isZh: boolean
  runtimeReady?: boolean
  runtimeRequest?: <T>(path: string, method?: 'GET' | 'POST' | 'PATCH' | 'DELETE', body?: unknown) => Promise<T>
}

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]!)
  return btoa(binary)
}

async function downloadTextFile(
  fileName: string,
  content: string,
  mimeType: string,
  workspaceRoot?: string
): Promise<void> {
  if (typeof window !== 'undefined' && typeof window.workwise?.saveWorkspaceFileAs === 'function') {
    const saved = await saveGeneratedWorkspaceFileAs({
      suggestedName: fileName,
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
  a.download = fileName
  a.click()
  URL.revokeObjectURL(url)
}

export function SafeCadWorkbenchPanel({
  projectName,
  workspaceRoot,
  isZh,
  runtimeReady = false,
  runtimeRequest
}: SafeCadWorkbenchPanelProps): ReactElement {
  const [preset, setPreset] = useState<CadPresetTemplateId>('pit-monitoring-plan')
  const [backend, setBackend] = useState<CadBackendOption>('dxf-offline')
  const [comHostApp, setComHostApp] = useState<CadComHostOption>('AutoCAD')
  const [extraNodes, setExtraNodes] = useState<CadNodePlacement[]>([])
  const [stagedPlan, setStagedPlan] = useState<CadPlanSnapshot | null>(null)
  const [appliedDxf, setAppliedDxf] = useState<string | null>(null)
  const [appliedScript, setAppliedScript] = useState<string | null>(null)
  const [undoGroups, setUndoGroups] = useState<CadUndoGroupItem[]>([])
  const [busy, setBusy] = useState<'plan' | 'apply' | 'rollback' | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [showComScript, setShowComScript] = useState(false)

  // Live instant SVG preview before staging (always crisp and unclipped)
  const instantPreview = useMemo(() => {
    const base = buildStandardPresetPlacements(preset, projectName)
    const entities = [
      ...base.extraEntities,
      ...base.nodes.flatMap((n) => expandStandardCadNode(n)),
      ...extraNodes.flatMap((n) => expandStandardCadNode(n))
    ]
    const svg = buildCadPreviewSvg({
      title: base.title,
      undoGroupId: 'PREVIEW-DRAFT',
      entities
    })
    const dxf = buildDxfDocument({
      title: base.title,
      undoGroupId: 'PREVIEW-DRAFT',
      entities
    })
    return { title: base.title, entities, svg, dxf }
  }, [extraNodes, preset, projectName])

  useEffect(() => {
    if (!runtimeReady || !runtimeRequest) return
    let cancelled = false
    void runtimeRequest<{ undoGroups?: CadUndoGroupItem[] }>('/v1/engineering/cad/undo-groups', 'GET')
      .then((res) => {
        if (!cancelled && Array.isArray(res?.undoGroups)) {
          setUndoGroups(res.undoGroups)
        }
      })
      .catch(() => {
        // Non-fatal: undo ledger starts empty if runtime is still warming up.
      })
    return () => {
      cancelled = true
    }
  }, [runtimeReady, runtimeRequest])

  const presetOptions: AccessibleSelectOption<CadPresetTemplateId>[] = [
    {
      value: 'pit-monitoring-plan',
      label: isZh ? '深基坑监测点平面布置图 (JGJ 120)' : 'Foundation Pit Monitoring Plan'
    },
    {
      value: 'shield-convergence-section',
      label: isZh ? '盾构双线收敛监测断面图 (GB 50911)' : 'Shield Tunnel Convergence Section'
    }
  ]

  const backendOptions: AccessibleSelectOption<CadBackendOption>[] = [
    {
      value: 'dxf-offline',
      label: isZh ? '跨平台离线 DXF (macOS / Windows)' : 'Cross-Platform Offline DXF'
    },
    {
      value: 'windows-com-script',
      label: isZh ? 'Windows AutoCAD / ZWCAD COM 安全脚本' : 'Windows AutoCAD / ZWCAD COM Script'
    }
  ]

  const comHostOptions: AccessibleSelectOption<CadComHostOption>[] = [
    { value: 'AutoCAD', label: 'AutoCAD (AutoCAD.Application)' },
    { value: 'ZWCAD', label: '中望 CAD (ZWCAD.Application)' }
  ]

  const handleAddStandardNode = (nodeType: CadStandardNodeType): void => {
    const idx = extraNodes.length + 1
    const spec = CAD_STANDARD_NODE_LIBRARY.find((item) => item.id === nodeType)
    const x = preset === 'pit-monitoring-plan' ? 10 + ((idx * 4.5) % 18) : -8 + ((idx * 3.8) % 16)
    const y = preset === 'pit-monitoring-plan' ? 2.6 : -4.8
    setExtraNodes((prev) => [
      ...prev,
      {
        nodeType,
        x: Math.round(x * 10) / 10,
        y,
        label: `${spec?.defaultLabelPrefix ?? nodeType}-ADD${idx}`
      }
    ])
    setStagedPlan(null)
    setNotice(null)
  }

  const handlePlanEdit = async (): Promise<void> => {
    setBusy('plan')
    setErrorMsg(null)
    setNotice(null)
    try {
      if (runtimeReady && runtimeRequest) {
        const res = await runtimeRequest<{ plan: CadPlanSnapshot }>('/v1/engineering/cad/plan', 'POST', {
          preset,
          projectName,
          backend,
          comHostApp,
          nodes: extraNodes
        })
        setStagedPlan(res.plan)
        setAppliedDxf(null)
        setAppliedScript(null)
        setNotice(
          isZh
            ? `已生成安全预览与一次性令牌（UndoGroup: ${res.plan.undoGroupId}）。请核验预览图后再点击「校验令牌并应用落盘」。`
            : `Staged plan with previewToken (UndoGroup: ${res.plan.undoGroupId}). Verify preview before applying.`
        )
      } else {
        // Offline local fallback when runtime is disconnected
        const localUndoId = `RW_UNDO_LOCAL_${Date.now().toString(36).toUpperCase()}`
        setStagedPlan({
          planId: `local_${Date.now().toString(36)}`,
          undoGroupId: localUndoId,
          previewToken: `rwcad_prev_local_${Math.random().toString(16).slice(2, 14)}`,
          planDigestSha256: 'offline-local-preview',
          expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
          title: instantPreview.title,
          backend,
          comHostApp,
          targetFileName: `${preset}-${localUndoId}.dxf`,
          entityCount: instantPreview.entities.length,
          layers: [...new Set(instantPreview.entities.map((e) => e.layer))],
          svgPreview: instantPreview.svg,
          dxfByteLength: instantPreview.dxf.length,
          disclaimer: '【AI 辅助制图声明】请由专业测绘/岩土工程师复核后再正式出图。'
        })
        setNotice(
          isZh
            ? `离线模式已生成预览草图与 UndoGroup (${localUndoId})，可直接下载 DXF 文件。`
            : `Offline preview generated (${localUndoId}).`
        )
      }
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(null)
    }
  }

  const handleApplyEdit = async (): Promise<void> => {
    if (!stagedPlan) return
    setBusy('apply')
    setErrorMsg(null)
    setNotice(null)
    try {
      if (runtimeReady && runtimeRequest && !stagedPlan.planId.startsWith('local_')) {
        const res = await runtimeRequest<{
          ok: true
          undoGroup: CadUndoGroupItem
          dxfContent: string
          comScriptContent?: string
          writtenFilePath?: string
          writtenScriptPath?: string
        }>('/v1/engineering/cad/apply', 'POST', {
          planId: stagedPlan.planId,
          previewToken: stagedPlan.previewToken,
          expectedDigestSha256: stagedPlan.planDigestSha256,
          ...(workspaceRoot ? { outputDir: workspaceRoot, workspaceRoot } : {})
        })
        setAppliedDxf(res.dxfContent)
        setAppliedScript(res.comScriptContent ?? null)
        setUndoGroups((prev) => [res.undoGroup, ...prev.filter((u) => u.undoGroupId !== res.undoGroup.undoGroupId)])
        setStagedPlan(null)
        setNotice(
          res.writtenFilePath
            ? isZh
              ? `安全落盘完成（UndoGroup: ${res.undoGroup.undoGroupId}）：已写入 ${res.writtenFilePath}${res.writtenScriptPath ? ` 及 COM 脚本 ${res.writtenScriptPath}` : ''}。可随时一键回滚。`
              : `Applied safely (${res.undoGroup.undoGroupId}) to ${res.writtenFilePath}.`
            : isZh
              ? `安全校验通过（UndoGroup: ${res.undoGroup.undoGroupId}），DXF 已就绪可导出。`
              : `Verified and applied (${res.undoGroup.undoGroupId}).`
        )
      } else {
        setAppliedDxf(instantPreview.dxf)
        setUndoGroups((prev) => [
          {
            undoGroupId: stagedPlan.undoGroupId,
            planId: stagedPlan.planId,
            title: stagedPlan.title,
            backend: stagedPlan.backend,
            comHostApp: stagedPlan.comHostApp,
            entityCount: stagedPlan.entityCount,
            appliedAt: new Date().toISOString(),
            status: 'applied'
          },
          ...prev
        ])
        setStagedPlan(null)
        setNotice(isZh ? '离线 DXF 已生成，可点击下方按钮另存为本地文件。' : 'Offline DXF ready for download.')
      }
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(null)
    }
  }

  const handleRollback = async (undoGroupId: string): Promise<void> => {
    setBusy('rollback')
    setErrorMsg(null)
    setNotice(null)
    try {
      if (runtimeReady && runtimeRequest && !undoGroupId.startsWith('RW_UNDO_LOCAL_')) {
        const res = await runtimeRequest<{ ok: true; undoGroup: CadUndoGroupItem; restoredFile: boolean }>(
          `/v1/engineering/cad/undo-groups/${encodeURIComponent(undoGroupId)}/rollback`,
          'POST',
          {}
        )
        setUndoGroups((prev) =>
          prev.map((item) => (item.undoGroupId === undoGroupId ? res.undoGroup : item))
        )
        setNotice(
          isZh
            ? `已安全回滚 UndoGroup ${undoGroupId}（已恢复/清理工作区 DXF 产物）。`
            : `Rolled back UndoGroup ${undoGroupId}.`
        )
      } else {
        setUndoGroups((prev) =>
          prev.map((item) =>
            item.undoGroupId === undoGroupId
              ? { ...item, status: 'rolled_back', rolledBackAt: new Date().toISOString() }
              : item
          )
        )
      }
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(null)
    }
  }

  const activeSvg = stagedPlan?.svgPreview ?? instantPreview.svg

  return (
    <section
      data-testid="monitoring-adv-panel-safe-cad"
      aria-label={isZh ? '安全 CAD 双后端制图工作台' : 'Safe CAD Dual-Backend Workbench'}
      className="space-y-4"
    >
      {/* Controls Bar */}
      <div className="grid grid-cols-1 gap-3 rounded-xl border border-ds-border-muted bg-ds-subtle p-3.5 lg:grid-cols-3">
        <div className="min-w-0 space-y-1">
          <span className="block text-[11.5px] font-medium text-ds-muted">
            {isZh ? '监测标准图纸模板' : 'Monitoring Drawing Template'}
          </span>
          <AccessibleSelect
            value={preset}
            options={presetOptions}
            onChange={(val) => {
              setPreset(val)
              setStagedPlan(null)
            }}
            ariaLabel={isZh ? '选择监测标准图纸模板' : 'Select monitoring drawing template'}
            testId="safe-cad-preset-select"
          />
        </div>

        <div className="min-w-0 space-y-1">
          <span className="block text-[11.5px] font-medium text-ds-muted">
            {isZh ? '双后端执行引擎' : 'Dual Execution Backend'}
          </span>
          <AccessibleSelect
            value={backend}
            options={backendOptions}
            onChange={(val) => {
              setBackend(val)
              setStagedPlan(null)
            }}
            ariaLabel={isZh ? '选择 CAD 执行后端' : 'Select CAD backend'}
            testId="safe-cad-backend-select"
          />
        </div>

        <div className="min-w-0 space-y-1">
          <span className="block text-[11.5px] font-medium text-ds-muted">
            {backend === 'windows-com-script'
              ? isZh
                ? 'Windows COM 宿主软件'
                : 'Windows COM Host'
              : isZh
                ? '两阶段安全动作'
                : 'Two-Phase Safe Actions'}
          </span>
          {backend === 'windows-com-script' ? (
            <AccessibleSelect
              value={comHostApp}
              options={comHostOptions}
              onChange={(val) => {
                setComHostApp(val)
                setStagedPlan(null)
              }}
              ariaLabel={isZh ? '选择 Windows CAD 宿主' : 'Select Windows CAD host'}
              testId="safe-cad-com-host-select"
            />
          ) : (
            <div className="flex h-9 items-center gap-1.5 rounded-lg border border-ds-border-muted bg-ds-card px-2.5 text-[11.5px] text-ds-muted">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span className="truncate">
                {isZh ? 'PreviewToken + UndoGroup 强约束' : 'PreviewToken + UndoGroup Guard'}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Standard Monitoring Block Library Picker */}
      <article className="space-y-2.5 rounded-xl border border-ds-border-muted bg-ds-card p-4">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-[13px] font-semibold text-ds-ink">
            <Layers className="h-4 w-4 text-accent" />
            <span>
              {isZh ? '轨道与岩土监测标准图块库（点击追加至当前图纸）' : 'Standard Monitoring CAD Block Library'}
            </span>
          </h3>
          {extraNodes.length > 0 ? (
            <button
              type="button"
              data-testid="safe-cad-clear-extra-nodes"
              onClick={() => {
                setExtraNodes([])
                setStagedPlan(null)
              }}
              className="rounded-md border border-ds-border-muted px-2 py-0.5 text-[11px] text-ds-muted hover:text-ds-ink"
            >
              {isZh ? `清空追加图元 (${extraNodes.length})` : `Clear added (${extraNodes.length})`}
            </button>
          ) : null}
        </header>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,185px),1fr))] gap-2">
          {CAD_STANDARD_NODE_LIBRARY.map((node) => (
            <button
              key={node.id}
              type="button"
              data-testid={`safe-cad-add-node-${node.id}`}
              onClick={() => handleAddStandardNode(node.id)}
              className="flex min-w-0 flex-col items-start gap-1 rounded-lg border border-ds-border-muted bg-ds-subtle p-2.5 text-left transition hover:border-accent/60 hover:bg-ds-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              <div className="flex w-full items-center justify-between gap-1.5">
                <span className="inline-flex items-center gap-1.5 font-mono text-[11.5px] font-bold text-ds-ink">
                  <span
                    aria-hidden="true"
                    className="inline-block h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: node.svgColor }}
                  />
                  {node.code} · {node.nameZh}
                </span>
                <Plus className="h-3.5 w-3.5 shrink-0 text-accent" />
              </div>
              <span className="text-[10.5px] text-ds-muted">{node.standardRef}</span>
            </button>
          ))}
        </div>
      </article>

      {/* Two-Phase Safe Action Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-ds-border-muted bg-ds-subtle p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="safe-cad-plan-btn"
            disabled={busy !== null}
            onClick={() => void handlePlanEdit()}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-accent/60 bg-ds-card px-3.5 text-[12.5px] font-semibold text-accent transition hover:bg-accent/10 disabled:opacity-50"
          >
            <PenTool className="h-3.5 w-3.5" />
            <span>{isZh ? '1. 生成预览与 PreviewToken' : '1. Plan & Mint PreviewToken'}</span>
          </button>

          <button
            type="button"
            data-testid="safe-cad-apply-btn"
            disabled={!stagedPlan || busy !== null}
            onClick={() => void handleApplyEdit()}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-4 text-[12.5px] font-semibold text-white transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-45"
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            <span>{isZh ? '2. 校验令牌并安全落盘' : '2. Verify Token & Apply'}</span>
          </button>

          {appliedDxf ? (
            <button
              type="button"
              data-testid="safe-cad-download-dxf"
              onClick={() =>
                void downloadTextFile(
                  `${preset}-railwise.dxf`,
                  appliedDxf,
                  'application/dxf',
                  workspaceRoot
                )
              }
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-ds-border-muted bg-ds-card px-3 text-[12px] font-medium text-ds-ink hover:bg-ds-hover"
            >
              <Download className="h-3.5 w-3.5 text-accent" />
              <span>{isZh ? '另存为 DXF' : 'Save DXF'}</span>
            </button>
          ) : null}

          {stagedPlan?.comScriptPreview || appliedScript ? (
            <button
              type="button"
              data-testid="safe-cad-toggle-com-script"
              onClick={() => setShowComScript((v) => !v)}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-ds-border-muted bg-ds-card px-3 text-[12px] font-medium text-ds-ink hover:bg-ds-hover"
            >
              <Code2 className="h-3.5 w-3.5" />
              <span>{showComScript ? (isZh ? '隐藏 COM 脚本' : 'Hide COM Script') : (isZh ? '查看 COM 脚本' : 'View COM Script')}</span>
            </button>
          ) : null}
        </div>

        {stagedPlan ? (
          <div
            data-testid="safe-cad-token-badge"
            className="flex flex-wrap items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 font-mono text-[11px] text-emerald-800 dark:text-emerald-300"
          >
            <span>Token: {stagedPlan.previewToken.slice(0, 22)}…</span>
            <span>·</span>
            <span>{stagedPlan.undoGroupId}</span>
          </div>
        ) : null}
      </div>

      {notice ? (
        <div
          data-testid="safe-cad-notice"
          role="status"
          className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-[12px] text-emerald-800 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-200"
        >
          {notice}
        </div>
      ) : null}

      {errorMsg ? (
        <div
          data-testid="safe-cad-error"
          role="alert"
          className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-[12px] text-rose-800 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-200"
        >
          {errorMsg}
        </div>
      ) : null}

      {/* Responsive SVG Preview */}
      <figure className="space-y-2 rounded-xl border border-ds-border-muted bg-ds-card p-3">
        <div
          data-testid="safe-cad-svg-preview"
          className="overflow-hidden rounded-lg border border-ds-border-muted bg-white p-1.5 [&>svg]:block [&>svg]:h-auto [&>svg]:w-full"
          dangerouslySetInnerHTML={{ __html: activeSvg }}
        />
        <figcaption className="text-[11px] text-ds-muted">
          {isZh
            ? `共 ${stagedPlan?.entityCount ?? instantPreview.entities.length} 个标准 CAD 图元（AC1015 DXF 兼容 AutoCAD / ZWCAD / LibreCAD）。必须先预览并获取一次性 previewToken 方可执行落盘。`
            : `${stagedPlan?.entityCount ?? instantPreview.entities.length} deterministic CAD entities (AC1015 DXF). PreviewToken is required before apply.`}
        </figcaption>
      </figure>

      {/* Optional Windows COM Undo-Bracketed Script Preview */}
      {showComScript && (stagedPlan?.comScriptPreview || appliedScript) ? (
        <pre
          data-testid="safe-cad-com-script-preview"
          className="max-h-56 overflow-auto rounded-xl border border-ds-border-muted bg-ds-subtle p-3.5 font-mono text-[11px] leading-relaxed text-ds-ink"
        >
          {stagedPlan?.comScriptPreview ?? appliedScript}
        </pre>
      ) : null}

      {/* UndoGroup Audit & Rollback Ledger */}
      <article className="space-y-2.5 rounded-xl border border-ds-border-muted bg-ds-card p-4">
        <header className="flex items-center justify-between">
          <h3 className="text-[13px] font-semibold text-ds-ink">
            {isZh ? 'UndoGroup 安全撤销台账' : 'UndoGroup Rollback Ledger'}
          </h3>
          <span className="font-mono text-[11px] text-ds-muted">
            {undoGroups.length} {isZh ? '条记录' : 'records'}
          </span>
        </header>
        {undoGroups.length === 0 ? (
          <p className="text-[12px] text-ds-muted">
            {isZh
              ? '尚无已落盘 CAD 操作记录。点击「生成预览与 PreviewToken」并应用后，所有变更均自动纳入 UndoGroup，支持一键无损回滚。'
              : 'No applied CAD edits yet. Applied changes appear here with 1-click UndoGroup rollback.'}
          </p>
        ) : (
          <ul data-testid="safe-cad-undo-list" className="space-y-2">
            {undoGroups.slice(0, 8).map((item) => (
              <li
                key={item.undoGroupId}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-ds-border-muted bg-ds-subtle px-3 py-2 text-[12px]"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2 font-medium text-ds-ink">
                    <span className="font-mono text-[11.5px]">{item.undoGroupId}</span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10.5px] font-semibold ${
                        item.status === 'applied'
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : 'bg-slate-500/15 text-ds-muted'
                      }`}
                    >
                      {item.status === 'applied' ? (isZh ? '已落盘' : 'Applied') : (isZh ? '已回滚' : 'Rolled back')}
                    </span>
                  </div>
                  <p className="truncate text-[11px] text-ds-muted">
                    {item.title} · {item.entityCount} {isZh ? '图元' : 'entities'} · {item.backend}
                  </p>
                </div>
                {item.status === 'applied' ? (
                  <button
                    type="button"
                    data-testid={`safe-cad-rollback-${item.undoGroupId}`}
                    disabled={busy !== null}
                    onClick={() => void handleRollback(item.undoGroupId)}
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-amber-400/60 bg-amber-500/10 px-2.5 text-[11.5px] font-medium text-amber-800 hover:bg-amber-500/20 dark:text-amber-300"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>{isZh ? '回滚撤销组' : 'Rollback'}</span>
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </article>
    </section>
  )
}
