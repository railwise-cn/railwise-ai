import { useEffect, useState, type ReactElement } from 'react'
import { Monitor, CheckCircle2 } from 'lucide-react'
import { TechnicalDetails } from '../ui/TechnicalDetails'
import { redactRuntimeText } from './conversation-visibility'
import { formatWorkspacePathForDisplay } from '../../lib/workspace-label'
import { useTranslation } from 'react-i18next'
import { BrowserApprovalDetails, browserApprovalFields } from './BrowserApprovalDetails'
import { taskReasonKey } from '../../agent/ag-ui-activity'
import type { TaskUserPresentation } from '@shared/agent-workbench'
import { parseCuaApprovalSummary, type CuaApprovalMetadata } from '@shared/managed-cua-driver'

function CuaApprovalDetails({ summary, meta }: { summary: string; meta: CuaApprovalMetadata }): ReactElement {
  const { t } = useTranslation('common')
  const [iconSrc, setIconSrc] = useState<string | null>(null)
  const [persisted, setPersisted] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    const path = meta.executablePath
    if (!path || !window.workwise?.resolveCuaDriverAppIcons) return
    let active = true
    void window.workwise.resolveCuaDriverAppIcons([path])
      .then((icons) => { if (active) setIconSrc(icons[path] ?? null) })
      .catch(() => undefined)
    return () => { active = false }
  }, [meta.executablePath])

  const rememberAllow = async (): Promise<void> => {
    if (saving || persisted) return
    setSaving(true)
    try {
      const res = await window.workwise?.upsertCuaDriverAppGrant?.({
        appId: meta.appId,
        displayName: meta.displayName,
        ...(meta.executablePath ? { executablePath: meta.executablePath } : {}),
        decision: meta.access === 'act' ? 'allow_act' : 'allow_observe'
      })
      if (res?.ok) setPersisted(true)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="mt-2 space-y-2 text-xs leading-relaxed">
      <div className="flex items-center gap-2.5 rounded-lg border border-ds-border bg-ds-subtle px-2.5 py-2">
        {iconSrc ? (
          <img src={iconSrc} alt="" className="h-7 w-7 shrink-0 rounded" />
        ) : (
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded bg-ds-card text-accent">
            <Monitor className="h-4 w-4" />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold text-ds-ink">{meta.displayName}</p>
          <p className="truncate font-mono text-[10px] text-ds-muted">{meta.appId}</p>
        </div>
        <span className="shrink-0 rounded-md bg-ds-card px-2 py-0.5 text-[11px] font-medium text-ds-ink">
          {meta.access === 'act' ? t('cuaDriverGrantAct') : t('cuaDriverGrantObserve')}
        </span>
      </div>
      <p className="text-ds-ink">{redactRuntimeText(summary)}</p>
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-ds-muted">
        <span>{meta.deliveryMode === 'foreground' ? t('cuaLiveModeForeground') : t('cuaLiveModeBackground')} · {meta.actionKind}</span>
        {persisted ? (
          <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="h-3.5 w-3.5" />
            {t('cuaApprovalRemembered')}
          </span>
        ) : (
          <button
            type="button"
            disabled={saving}
            onClick={() => void rememberAllow()}
            className="rounded-md border border-ds-border bg-ds-card px-2 py-0.5 font-medium text-ds-ink transition hover:bg-ds-hover disabled:opacity-50"
          >
            {t('cuaApprovalRememberApp')}
          </button>
        )}
      </div>
    </div>
  )
}

export function ApprovalOperationDetails({ summary, toolName, presentation }: {
  summary: string
  toolName?: string
  presentation?: TaskUserPresentation
}): ReactElement {
  const { t } = useTranslation('common')
  const cuaParsed = parseCuaApprovalSummary(summary)
  if (cuaParsed.meta) return <CuaApprovalDetails summary={cuaParsed.text} meta={cuaParsed.meta} />
  if (browserApprovalFields(summary)) return <BrowserApprovalDetails summary={summary} />
  const isHost = presentation?.scope === 'host' || toolName === 'request_host_shell' || summary.startsWith('Run request_host_shell\n')
  const reason = isHost ? 'approval_host_shell' : presentation?.reason ?? 'approval_required'
  const webFetchOrigin = toolName === 'web_fetch'
    ? /^Read public web page\r?\nOrigin: (https?:\/\/[^/\s?#]+)\r?\nEffect: Read page content only\.$/.exec(summary)?.[1]
    : undefined
  if (webFetchOrigin) return <div className="mt-2 text-xs leading-relaxed">
    <p className="font-medium">{t('approvalWebFetchTitle')}</p>
    <dl className="mt-2 flex flex-wrap gap-x-2 text-ds-muted">
      <dt>{t('approvalWebFetchOrigin')}</dt>
      <dd className="min-w-0 break-all">{webFetchOrigin}</dd>
    </dl>
    <p className="mt-2">{t('approvalWebFetchImpact')}</p>
    <TechnicalDetails detail={redactRuntimeText(summary)} label={t('approvalScopeDetails')} />
  </div>
  const fileSummary = isHost ? null : /^Run (write|edit)\r?\nTarget: <workspace>\/([^\r\n]+)(?:\r?\n|$)/.exec(summary)
  const action = fileSummary?.[1]
  const target = fileSummary?.[2]
  const fileChange = (action === 'write' || action === 'edit') && (!toolName || toolName === action) &&
    target && !target.includes('\\') && target.split('/').every(part => part && part !== '..' && part !== '.')
    ? { action, target: redactRuntimeText(target) } : null
  const folderLine = isHost ? /^Workspace(?: \(JSON\))?: (.+)$/m.exec(summary)?.[1] : undefined
  let folder = folderLine
  if (folderLine?.startsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(folderLine)
      if (typeof parsed === 'string') folder = parsed
    } catch { /* Older receipts already contain a displayable folder. */ }
  }
  return <div className="mt-2 text-xs leading-relaxed">
    {fileChange ? <>
      <p className="font-medium">{t(fileChange.action === 'write' ? 'approvalOperationWriteFile' : 'approvalOperationEditFile')}</p>
      <dl className="mt-2 flex flex-wrap gap-x-2 text-ds-muted">
        <dt>{t('approvalOperationWorkspaceFile')}</dt>
        <dd className="min-w-0 break-all">{fileChange.target}</dd>
      </dl>
      <p className="mt-2">{t(fileChange.action === 'write' ? 'approvalOperationWriteImpact' : 'approvalOperationEditImpact')}</p>
    </> : <p>{t(taskReasonKey(reason))}</p>}
    {folder ? <dl className="mt-2 flex flex-wrap gap-x-2 text-ds-muted">
      <dt>{t('approvalOperationWorkspace')}</dt>
      <dd className="min-w-0 break-all">{formatWorkspacePathForDisplay(redactRuntimeText(folder))}</dd>
    </dl> : null}
    <TechnicalDetails detail={redactRuntimeText(summary)} label={t('approvalScopeDetails')} />
  </div>
}
