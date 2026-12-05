import { useEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentProfileV1, TaskPermissionSnapshotV1, TaskRunV1 } from '@shared/agent-workbench'
import { runtimeTaskPermissionsPath, runtimeThreadPath } from '@shared/runtime-endpoints'
import { formatRuntimeError } from '../../lib/format-runtime-error'
import { localizeAgentName } from '../../lib/agent-profile-labels'
import { redactRuntimeText } from './conversation-visibility'

/** Explicit task-scoped confirmation. Reading this panel never changes authority or resumes work. */
export function TaskPermissionPanel({ taskId, onConfirmed, onContinue, autoLoad = false, revision, workspaceWriteRequired = false }: { taskId: string; onConfirmed: (message: string) => void; onContinue?: (task: TaskRunV1, permission: TaskPermissionSnapshotV1) => Promise<void>; autoLoad?: boolean; revision?: number; workspaceWriteRequired?: boolean }): ReactElement {
  const { t, i18n } = useTranslation('common')
  const lang = i18n?.resolvedLanguage ?? i18n?.language ?? 'zh'
  const zh = lang.toLowerCase().startsWith('zh')
  const [snapshot, setSnapshot] = useState<TaskPermissionSnapshotV1 | null>(null)
  const [task, setTask] = useState<TaskRunV1 | null>(null)
  const [profiles, setProfiles] = useState<AgentProfileV1[]>([])
  const [agentRevision, setAgentRevision] = useState(0)
  const [agentId, setAgentId] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [editScope, setEditScope] = useState(false)
  const [duration, setDuration] = useState<'task'|'next_operation'>('task')
  const [scopeFields, setScopeFields] = useState({ readPaths: '', writePaths: '', networkOrigins: '', providerIds: '', externalTargets: '' })
  const loadGeneration = useRef(0)
  const terminal = Boolean(task && (['completed', 'cancelled'].includes(task.status) || task.status === 'failed' && snapshot?.recoveryEligible !== true))
  const expired = Boolean(snapshot?.grant && (snapshot.grant.status === 'expired' || Date.parse(snapshot.grant.expiresAt) <= Date.now()))
  const canGrantWorkspaceWrite = !workspaceWriteRequired || Boolean(snapshot?.canWritePaths && snapshot.workspaceRoot)
  const continueAfterGrant = Boolean(onContinue && task?.status === 'waiting_user' && reviewGrantIsCurrent(snapshot) && canGrantWorkspaceWrite)
  const run = async (operation: () => Promise<void>): Promise<void> => {
    if (pending) return
    setPending(true); setError('')
    try { await operation() } catch (next) {
      const candidate = next instanceof Error ? next.message.trim() : ''
      const safeFallback = candidate && !/^Error invoking remote method|\{|^[a-z0-9]+(?:_[a-z0-9]+)+$/i.test(candidate)
        ? redactRuntimeText(candidate)
        : t('taskPermissionReadFailed')
      setError(formatRuntimeError(next, safeFallback))
    }
    finally { setPending(false) }
  }
  const load = async (): Promise<void> => {
    const generation = ++loadGeneration.current
    const [permission, current] = await Promise.all([window.workwise.getTaskPermissions(taskId), window.workwise.getTaskRun(taskId)])
    if (generation !== loadGeneration.current) return
    if (!current) throw new Error(t('taskPermissionReadFailed'))
    setSnapshot(permission); setTask(current); setConfirmed(false)
    const scope = permission.grant?.scope
    setScopeFields({ readPaths: (scope?.readPaths ?? (permission.workspaceRoot ? [permission.workspaceRoot] : [])).join('\n'),
      writePaths: permission.sandboxMode === 'read-only' && !permission.canWritePaths ? '' : (scope?.writePaths ?? (permission.workspaceRoot ? [permission.workspaceRoot] : [])).join('\n'),
      networkOrigins: scope?.networkOrigins?.join('\n') ?? '', providerIds: scope?.providerIds?.join('\n') ?? '', externalTargets: scope?.externalTargets?.join('\n') ?? '' })
    setEditScope(workspaceWriteRequired && permission.canWritePaths === true && Boolean(permission.workspaceRoot))
    const [agents, thread] = await Promise.all([
      window.workwise.listAgentProfiles(permission.workspaceRoot),
      window.workwise.runtimeRequest(runtimeThreadPath(current.threadId), 'GET')
    ])
    if (generation !== loadGeneration.current) return
    if (!thread.ok) throw new Error(t('taskPermissionReadFailed'))
    const value = JSON.parse(thread.body) as { agentRevision?: number }
    setAgentRevision(value.agentRevision ?? 0); setProfiles(agents.profiles)
  }
  useEffect(() => {
    if (autoLoad) void run(load)
    return () => { loadGeneration.current++ }
  }, [taskId, revision, autoLoad, workspaceWriteRequired])
  const allow = async (): Promise<void> => {
    if (terminal || !snapshot || !confirmed || !snapshot.canConfirm || !canGrantWorkspaceWrite) return
    const generation = loadGeneration.current
    const continuation = continueAfterGrant && reviewGrantIsCurrent(snapshot) ? onContinue : undefined
    const result: {task?: TaskRunV1; permission: TaskPermissionSnapshotV1; resumed?: boolean} = await window.workwise.confirmTaskPermissions(taskId, {
      expectedRevision: snapshot.taskRevision, scopeHash: snapshot.scopeHash, confirmed: true,
      approvalPolicy: 'on-request', ttlSeconds: 900, idempotencyKey: crypto.randomUUID(), duration,
      ...(editScope || workspaceWriteRequired ? { scope: {
        readPaths: lines(scopeFields.readPaths), writePaths: lines(scopeFields.writePaths),
        ...(scopeFields.networkOrigins.trim() ? { networkOrigins: lines(scopeFields.networkOrigins) } : {}),
        ...(scopeFields.providerIds.trim() ? { providerIds: lines(scopeFields.providerIds) } : {}),
        ...(scopeFields.externalTargets.trim() ? { externalTargets: lines(scopeFields.externalTargets) } : {})
      } } : {})
    })
    // A response from a closed or replaced review must never continue its task.
    if (generation !== loadGeneration.current) return
    if (result.resumed === true || result.permission.taskId !== taskId || result.task && result.task.id !== taskId || task?.status === 'failed' && (!result.task || result.task.status !== 'paused' || result.resumed !== false)) throw new Error(t('taskPermissionRecoveryReadFailed'))
    if (continuation && (result.resumed !== false || !result.task || result.task.status !== 'waiting_user' || result.task.threadId !== task?.threadId ||
      !Number.isSafeInteger(result.task.revision) || result.task.revision <= snapshot.taskRevision || result.permission.taskRevision !== result.task.revision ||
      !result.permission.canConfirm || result.permission.approvalPolicy !== 'on-request' || result.permission.workspaceRoot !== snapshot.workspaceRoot ||
      result.permission.workspaceRevision !== snapshot.workspaceRevision || result.permission.agentRevision !== snapshot.agentRevision ||
      result.permission.grant?.status !== 'active' || !result.permission.grant.id || result.permission.grant.id === snapshot.grant?.id || result.permission.grant.duration !== duration ||
      !Number.isFinite(Date.parse(result.permission.grant.expiresAt)) || Date.parse(result.permission.grant.expiresAt) <= Date.now())) throw new Error(t('taskPermissionRecoveryReadFailed'))
    setSnapshot(result.permission); if (result.task) setTask(result.task); setConfirmed(false)
    if (continuation) await continuation(result.task!, result.permission)
    else onConfirmed(t('taskPermissionSaved'))
  }
  const revoke = async (restoreBase = false):Promise<void> => {
    if(terminal || !snapshot?.grant || restoreBase && snapshot.canRestoreBase !== true)return
    const response=await window.workwise.runtimeRequest(runtimeTaskPermissionsPath(taskId),'DELETE',JSON.stringify({expectedRevision:snapshot.taskRevision,permissionId:snapshot.grant.id,idempotencyKey:crypto.randomUUID(),...(restoreBase ? {restoreBase:true} : {})}))
    if(!response.ok)throw new Error(JSON.parse(response.body).message || t('taskPermissionReadFailed'))
    if (restoreBase) {
      const result = JSON.parse(response.body) as {task?: TaskRunV1; permission?: TaskPermissionSnapshotV1; resumed?: boolean}
      if (result.resumed !== false || result.task?.id !== taskId || result.task.status !== 'paused' || result.permission?.taskId !== taskId) throw new Error(t('taskPermissionRecoveryReadFailed'))
    }
    await load()
    onConfirmed(t(restoreBase ? 'taskPermissionBaseRestored' : 'taskPermissionRevoked'))
  }
  const selectAgent = async (): Promise<void> => {
    if (!task || !agentId || !confirmed || !['waiting_user', 'stalled', 'paused'].includes(task.status)) return
    await window.workwise.setThreadAgent(task.threadId, { agentId, expectedRevision: agentRevision, idempotencyKey: crypto.randomUUID() })
    await load()
    onConfirmed(t('taskPermissionAgentSaved'))
  }
  return <div className="mt-3 rounded-xl border border-ds-border-muted bg-ds-main/45 p-3 text-xs">
    <div className="flex items-center justify-between gap-2">
      <button type="button" disabled={pending} onClick={() => void run(load)} className="rounded-lg border border-ds-border bg-ds-card px-2.5 py-1 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover disabled:opacity-50">{t('taskPermissionReview')}</button>
    </div>
    {snapshot ? <div className="mt-2.5 space-y-2.5">
      <div>
        <p className="font-semibold text-ds-ink">{snapshot.taskTitle}</p>
        <p className="mt-0.5 break-all text-ds-muted">{t('capabilityWorkspace')}: {snapshot.workspaceRoot ? redactRuntimeText(snapshot.workspaceRoot) : t('capabilityWorkspaceUnknown')}</p>
      </div>
      {snapshot.executionGrants?.length ? <details className="rounded-lg border border-ds-border-muted bg-ds-card/70 px-2.5 py-2"><summary className="cursor-pointer font-medium text-ds-muted">{t('taskPermissionExecutionHistory')}</summary>
        {[...snapshot.executionGrants].reverse().map(grant => <div key={grant.turnId} className="mt-2 space-y-1 border-t border-ds-border-muted pt-2">
          <p>{t('taskPermissionExecutionRecorded', { at: new Date(grant.issuedAt).toLocaleString() })}</p>
          <p className="break-all">{grant.workspaceRoot} · {grant.sandboxMode} · {grant.approvalPolicy}</p>
          <p className="break-all">{t('taskPermissionExecutionTools')} {grant.allowedToolNames?.join(', ') || t('capabilityNoTools')}</p>
          <p className="break-all">{t('taskPermissionScopeRead')} {(grant.readPathAllowlist ?? grant.pathAllowlist).join(', ') || '—'}</p>
          <p className="break-all">{t('taskPermissionScopeWrite')} {(grant.writePathAllowlist ?? grant.pathAllowlist).join(', ') || '—'}</p>
          <p className="break-all">{t('taskPermissionScopeNetwork')} {grant.networkAllowlist.join(', ') || '—'}</p>
          <p className="break-all">{t('taskPermissionScopeProviders')} {grant.allowedProviderIds?.join(', ') || '—'}</p>
          <p className="break-all">{t('taskPermissionTargets')} {grant.externalTargets.join(', ') || '—'}</p>
          <p className="break-all">{t('taskPermissionConnectorScopes')} {grant.connectorScopes.join(', ') || '—'}</p>
        </div>)}
      </details> : null}
      <details className="rounded-lg border border-ds-border-muted bg-ds-card/70 px-2.5 py-2">
        <summary className="cursor-pointer select-none font-medium text-ds-muted hover:text-ds-ink">{zh ? '查看权限边界与详情' : 'View permission limits & details'}</summary>
        <div className="mt-2 space-y-2">
          <p className="text-ds-muted">{t('taskPermissionCeilingNotice')}</p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            <dt className="text-ds-muted">{t('capabilityWorkspaceTrust')}</dt><dd>{t(`settings:agentCenterTrust_${snapshot.workspaceTrust}`)}</dd>
            <dt className="text-ds-muted">{t('taskPermissionAgent')}</dt><dd>{snapshot.agentName || t('taskPermissionLegacyAgent')}</dd>
            <dt className="text-ds-muted">{t('capabilityAgentTrust')}</dt><dd>{snapshot.agentTrust ? t(`settings:agentCenterTrust_${snapshot.agentTrust}`) : t('capabilityStateUnknown')}</dd>
            <dt className="text-ds-muted">{t('capabilitySandbox')}</dt><dd>{t(({ 'read-only': 'sandboxReadOnlyShort', 'workspace-write': 'sandboxWorkspaceWriteShort', 'danger-full-access': 'sandboxFullAccessShort', 'external-sandbox': 'sandboxExternalShort' } as Record<string, string>)[snapshot.sandboxMode ?? ''] ?? 'capabilityStateUnknown')}</dd>
            <dt className="text-ds-muted">{t('composerApprovalShort')}</dt><dd>{t(({ auto: 'approvalAutoShort', 'on-request': 'approvalOnRequestShort', untrusted: 'approvalUntrustedShort', suggest: 'approvalSuggestShort', never: 'approvalNeverShort' } as Record<string, string>)[snapshot.approvalPolicy] ?? 'capabilityStateUnknown')}</dd>
            <dt className="text-ds-muted">{t('taskPermissionTools')}</dt><dd className="break-all">{snapshot.toolAllowlist?.join(', ') || t(snapshot.toolAllowlist ? 'taskPermissionEmptyAllowlist' : snapshot.agentTrust ? 'taskPermissionNoExtraAllowlist' : 'capabilityStateUnknown')}</dd>
            <dt className="text-ds-muted">{t('taskPermissionMcp')}</dt><dd className="break-all">{snapshot.mcpAllowlist?.join(', ') || t(snapshot.mcpAllowlist ? 'taskPermissionEmptyAllowlist' : snapshot.agentTrust ? 'taskPermissionNoExtraAllowlist' : 'capabilityStateUnknown')}</dd>
            <dt className="text-ds-muted">{t('taskPermissionTargets')}</dt><dd className="break-all">{snapshot.externalTargets?.join('; ') || t(snapshot.externalTargets ? 'taskPermissionTargetsUnconfirmed' : 'capabilityStateUnknown')}</dd>
          </dl>
          {snapshot.connectorScopeSources?.length ? <div className="space-y-1"><p className="text-ds-muted">{t('taskPermissionConnectorScopes')}</p>{snapshot.connectorScopeSources.map((source, index) => <p className="break-all" key={`${source.provider}:${source.source}:${index}`}>
            {source.provider}: {source.scopes.join(', ')} — {t(source.source === 'task_requirements' ? 'taskPermissionRequiredScopesSource' : source.source === 'tool_catalog' ? 'taskPermissionCatalogScopesSource' : 'taskPermissionRecordedScopesSource')}
            {source.expiresAt ? ` (${t('taskPermissionExpires', { at: new Date(source.expiresAt).toLocaleString() })})` : ''}
          </p>)}</div> : null}
        </div>
      </details>
      {!terminal ? <p className="text-ds-muted">{t('taskPermissionScope')}</p> : null}
      {snapshot.grant ? <p className="text-ds-muted">{t('taskPermissionExpires', { at: new Date(snapshot.grant.expiresAt).toLocaleString() })}</p> : null}
      {expired ? <p className="text-amber-700 dark:text-amber-300">{t('taskPermissionExpired')}</p> : null}
      {!terminal ? <>
      {snapshot.canRestoreBase === true && snapshot.grant ? <div className="space-y-2 rounded-lg border border-ds-border-muted bg-ds-card/70 p-2.5"><p>{t('taskPermissionBaseScopeNotice')}</p><button type="button" disabled={pending} onClick={() => void run(() => revoke(true))} className="rounded-lg bg-accent px-3 py-1.5 text-white disabled:opacity-50">{t('taskPermissionRestoreBase')}</button></div> : null}
      {snapshot.grant?.scope ? <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1"><dt className="text-ds-muted">{t('taskPermissionScopeRead')}</dt><dd className="break-all">{snapshot.grant.scope.readPaths?.join(', ') || '—'}</dd><dt className="text-ds-muted">{t('taskPermissionScopeWrite')}</dt><dd className="break-all">{snapshot.grant.scope.writePaths?.join(', ') || '—'}</dd></dl> : null}
      {snapshot.grant?.status === 'active' && !expired ? <button type="button" disabled={pending} onClick={() => void run(revoke)} className="rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-ds-ink hover:bg-ds-hover">{t('taskPermissionRevoke')}</button> : null}
      {snapshot.reason ? <p className="text-ds-muted">{snapshot.reason}</p> : null}
      {workspaceWriteRequired && !canGrantWorkspaceWrite ? <p role="status" className="text-ds-muted">{t('taskPermissionWriteUnavailable')}</p> : null}
      <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-ds-border-muted bg-ds-card px-2.5 py-2"><input type="checkbox" className="mt-0.5" checked={confirmed} disabled={pending} onChange={event => setConfirmed(event.target.checked)} /><span className="leading-4 text-ds-ink">{t('taskPermissionConfirmScope')}</span></label>
      {snapshot.canConfirm ? <div className="space-y-2">
        <label className="flex items-center justify-between gap-2 text-ds-muted"><span>{t('taskPermissionDuration')}</span><select value={duration} onChange={event => { setDuration(event.target.value as 'task'|'next_operation'); setConfirmed(false) }} className="rounded-lg border border-ds-border bg-ds-card px-2 py-1 text-ds-ink">
          <option value="task">{t('taskPermissionDurationTask')}</option><option value="next_operation">{t('taskPermissionDurationOnce')}</option>
        </select></label>
        {!workspaceWriteRequired ? <button type="button" onClick={() => { setEditScope(!editScope); setConfirmed(false) }} className="text-accent hover:underline">{t('taskPermissionScopeEdit')}</button> : null}
        {editScope || workspaceWriteRequired ? (
          <details open={editScope && !workspaceWriteRequired} className="rounded-lg border border-ds-border-muted bg-ds-card/70 px-2.5 py-2">
            <summary className="cursor-pointer select-none font-medium text-ds-muted hover:text-ds-ink">{zh ? '自定义路径与高级范围' : 'Customize paths & advanced scope'}</summary>
            <div className="mt-2 space-y-2"><p className="text-ds-muted">{t('taskPermissionScopeHint')}</p>{([
              ['readPaths', 'taskPermissionScopeRead'], ['writePaths', 'taskPermissionScopeWrite'], ['networkOrigins', 'taskPermissionScopeNetwork'],
              ['providerIds', 'taskPermissionScopeProviders'], ['externalTargets', 'taskPermissionTargets']
            ] as const).map(([field, label]) => <label key={field} className="block text-ds-muted">{t(label)}<textarea rows={2} value={scopeFields[field]} disabled={field === 'writePaths' && snapshot.sandboxMode === 'read-only' && !snapshot.canWritePaths} onChange={event => { setScopeFields(current => ({ ...current, [field]: event.target.value })); setConfirmed(false) }} className="mt-1 block w-full rounded-lg border border-ds-border bg-ds-main p-2 font-mono text-[11px] text-ds-ink" /></label>)}</div>
          </details>
        ) : null}
      </div> : null}
      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        <button type="button" disabled={pending || !confirmed || !snapshot.canConfirm || !canGrantWorkspaceWrite || workspaceWriteRequired && lines(scopeFields.writePaths).length === 0} onClick={() => void run(allow)} className="rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white transition hover:brightness-105 disabled:opacity-45">{t(continueAfterGrant ? 'taskPermissionAllowAndContinue' : expired ? 'taskPermissionRenew' : 'taskPermissionAllow')}</button>
      </div>
      {profiles.length && task && ['waiting_user', 'stalled', 'paused'].includes(task.status) ? (
        <details className="rounded-lg border border-ds-border-muted bg-ds-card/70 px-2.5 py-2">
          <summary className="cursor-pointer select-none font-medium text-ds-muted hover:text-ds-ink">{zh ? '切换当前任务智能体（可选）' : 'Switch agent for this task (optional)'}</summary>
          <div className="mt-2 flex flex-wrap gap-2">
            <select aria-label={t('taskPermissionSelectAgent')} value={agentId} disabled={pending} onChange={event => setAgentId(event.target.value)} className="min-w-0 flex-1 rounded-lg border border-ds-border bg-ds-card px-2 py-1 text-ds-ink">
              <option value="">{t('taskPermissionSelectAgent')}</option>{profiles.map(profile => <option key={profile.id} value={profile.id}>{localizeAgentName(profile, lang)}</option>)}
            </select>
            <button type="button" disabled={pending || !confirmed || !agentId} onClick={() => void run(selectAgent)} className="rounded-lg border border-ds-border bg-ds-card px-2.5 py-1 text-ds-ink hover:bg-ds-hover disabled:opacity-50">{t('taskPermissionApplyAgent')}</button>
          </div>
        </details>
      ) : null}
      </> : null}
    </div> : null}
    {error ? <p role="alert" className="mt-2 whitespace-pre-wrap text-red-700 dark:text-red-300">{error}</p> : null}
  </div>
}

function lines(value: string): string[] { return value.split('\n').map(item => item.trim()).filter(Boolean) }
function reviewGrantIsCurrent(snapshot: TaskPermissionSnapshotV1 | null): boolean {
  return Boolean(snapshot && (!snapshot.grant || snapshot.grant.status === 'active' && Number.isFinite(Date.parse(snapshot.grant.expiresAt)) && Date.parse(snapshot.grant.expiresAt) > Date.now()))
}
