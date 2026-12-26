import { useCallback, useEffect, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { CheckCircle2, AlertTriangle, Monitor, ShieldAlert, ExternalLink, Trash2, RefreshCw, Download, Sparkles } from 'lucide-react'
import type {
  CuaAppGrantDecision,
  CuaDriverDeliveryPreference,
  CuaDriverExecutionMode,
  CuaDriverPermissionPane,
  CuaDriverSource,
  ManagedCuaDriverResult,
  ManagedCuaDriverStatus
} from '@shared/managed-cua-driver'
import { TechnicalDetails } from '../ui/TechnicalDetails'
import { AccessibleSelect } from '../ui/AccessibleSelect'
import { CuaSetupWizardModal } from './CuaSetupWizardModal'
import { useConnectionNotice } from './use-connection-notice'
import { cuaDriverStatusStore } from '../../lib/cua-driver-status-store'

export function ManagedCuaDriverConnection({ onChanged }: { onChanged?: () => void | Promise<void> }): ReactElement {
  const { t, i18n } = useTranslation('common')
  const zh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('zh')
  const [status, setStatus] = useState<ManagedCuaDriverStatus>()
  const [busy, setBusy] = useState(false)
  const { message, detail, setMessage, reportError } = useConnectionNotice()

  const [source, setSource] = useState<CuaDriverSource>('managed')
  const [executionMode, setExecutionMode] = useState<CuaDriverExecutionMode>('observe')
  const [deliveryPreference, setDeliveryPreference] = useState<CuaDriverDeliveryPreference>('foreground')
  const [showVisualOverlay, setShowVisualOverlay] = useState(true)
  const [showLivePreview, setShowLivePreview] = useState(true)
  const [blockedAppsText, setBlockedAppsText] = useState('')
  const [enabled, setEnabled] = useState(false)
  const [appIcons, setAppIcons] = useState<Record<string, string | null>>({})
  const [wizardOpen, setWizardOpen] = useState(false)

  const apply = useCallback((result: ManagedCuaDriverResult): void => {
    const next = result.status
    cuaDriverStatusStore.applyResult(result)
    setStatus(next)
    setSource(next.source)
    setExecutionMode(next.executionMode)
    setDeliveryPreference(next.deliveryPreference)
    setShowVisualOverlay(next.showVisualOverlay)
    setShowLivePreview(next.showLivePreview)
    setBlockedAppsText(next.blockedAppIds.join('\n'))
    setEnabled(next.enabled)
    setMessage(result.message ?? next.message ?? '')
  }, [setMessage])

  const run = async (operation: () => Promise<ManagedCuaDriverResult>): Promise<void> => {
    setBusy(true)
    setMessage('')
    try {
      apply(await operation())
      await onChanged?.()
    } catch (error) {
      reportError(error)
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    let active = true
    if (typeof window.workwise?.diagnoseCuaDriver !== 'function') return
    void window.workwise.diagnoseCuaDriver()
      .then((result) => { if (active) apply(result) })
      .catch((error) => { if (active) reportError(error) })
    return () => { active = false }
  }, [apply, reportError])

  // Auto-poll OS permissions every 1.5s while macOS permissions are pending so the panel flips green immediately after the user toggles System Settings.
  const permissionsPlatform = status?.permissions.platform
  const permissionsReady = status?.permissions.ready
  useEffect(() => {
    if (permissionsPlatform !== 'darwin' || permissionsReady !== false) return
    const timer = window.setInterval(() => {
      void window.workwise.checkCuaDriverPermissions(false).then((perms) => {
        if (perms.ready) {
          void window.workwise.diagnoseCuaDriver().then((res) => {
            apply(res)
            void onChanged?.()
          })
        } else {
          setStatus((prev) => (prev ? { ...prev, permissions: perms } : prev))
        }
      }).catch(() => undefined)
    }, 1500)
    return () => window.clearInterval(timer)
  }, [permissionsPlatform, permissionsReady, apply, onChanged])

  // Resolve native icons for persisted app grants.
  useEffect(() => {
    const paths = (status?.appGrants ?? [])
      .map((grant) => grant.executablePath)
      .filter((p): p is string => Boolean(p))
    if (!paths.length || !window.workwise?.resolveCuaDriverAppIcons) return
    let active = true
    void window.workwise.resolveCuaDriverAppIcons(paths)
      .then((icons) => { if (active) setAppIcons(icons) })
      .catch(() => undefined)
    return () => { active = false }
  }, [status?.appGrants])

  const save = async (): Promise<ManagedCuaDriverResult> => {
    if (!status) throw new Error(t('cuaDriverCheckFirst'))
    const blockedAppIds = [...new Set(blockedAppsText.split(/[\r\n,，]+/).map((v) => v.trim()).filter(Boolean))]
    return window.workwise.configureCuaDriver({
      enabled,
      source,
      executionMode,
      deliveryPreference,
      showVisualOverlay,
      showLivePreview,
      blockedAppIds,
      expectedRevision: status.revision
    })
  }

  const updateGrantDecision = async (appId: string, displayName: string, executablePath: string | undefined, decision: CuaAppGrantDecision): Promise<void> => {
    await run(() => window.workwise.upsertCuaDriverAppGrant({
      appId,
      displayName,
      ...(executablePath ? { executablePath } : {}),
      decision,
      expectedRevision: status?.revision
    }))
  }

  const revokeGrant = async (appId: string): Promise<void> => {
    await run(() => window.workwise.revokeCuaDriverAppGrant({ appId, expectedRevision: status?.revision }))
  }

  const openOrRequestPermission = async (pane: CuaDriverPermissionPane): Promise<void> => {
    try {
      if (window.workwise.openCuaDriverDragHelper) {
        await window.workwise.openCuaDriverDragHelper(pane)
        return
      }
      if (window.workwise.requestCuaDriverPermission) {
        const perms = await window.workwise.requestCuaDriverPermission(pane)
        setStatus((prev) => (prev ? { ...prev, permissions: perms } : prev))
        return
      }
      await window.workwise.openCuaDriverPermissionSettings(pane)
    } catch (error) {
      reportError(error)
    }
  }

  const perms = status?.permissions
  const isMac = perms?.platform === 'darwin'
  const isWin = perms?.platform === 'win32'

  return (
    <section className="mt-4 space-y-4 text-[12px]" aria-label={t('cuaDriverConfiguration')}>
      {/* 1. Status & Installation */}
      <div className="rounded-xl border border-ds-border bg-ds-subtle p-3 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold text-ds-ink">{t(`cuaDriverState_${status?.state ?? 'checking'}`)}</span>
          {status?.version ? <span className="rounded-md bg-ds-card px-2 py-0.5 font-mono text-[11px] text-ds-muted">v{status.version}</span> : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            data-testid="cua-open-wizard-from-settings"
            onClick={() => setWizardOpen(true)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 font-medium text-white transition hover:brightness-105 disabled:opacity-50"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>{zh ? '一键引导向导（含拖入权限与自检）' : 'Guided Setup Wizard'}</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void run(() => window.workwise.installCuaDriver())}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-3 font-medium text-ds-ink transition hover:bg-ds-hover disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" />
            {t('cuaDriverInstall')}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void run(() => window.workwise.diagnoseCuaDriver())}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-3 font-medium text-ds-ink transition hover:bg-ds-hover disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
            {t('cuaDriverCheck')}
          </button>
        </div>
        {status?.systemInstallation?.found ? (
          <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px] text-ds-muted">
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="radio" name="cua-source" checked={source === 'managed'} disabled={busy} onChange={() => setSource('managed')} />
              <span>{t('cuaDriverSourceManaged')}</span>
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="radio" name="cua-source" checked={source === 'system'} disabled={busy} onChange={() => setSource('system')} />
              <span>{t('cuaDriverSourceSystem')}</span>
            </label>
          </div>
        ) : null}
      </div>

      {/* 2. OS Permissions */}
      <div className="rounded-xl border border-ds-border bg-ds-card p-3 space-y-2">
        <h4 className="text-[12px] font-semibold text-ds-ink">{t('cuaDriverPermissionsTitle')}</h4>
        {isMac ? (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5">
                {perms.accessibility === 'granted'
                  ? <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                  : <AlertTriangle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />}
                <span>{t('cuaDriverPermAccessibility')}</span>
              </span>
              <button
                type="button"
                onClick={() => void openOrRequestPermission('accessibility')}
                className="inline-flex items-center gap-1 text-accent hover:underline"
              >
                <span>{t('cuaDriverOpenSettings')}</span>
                <ExternalLink className="h-3 w-3" />
              </button>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5">
                {perms.screenRecording === 'granted'
                  ? <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                  : <AlertTriangle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />}
                <span>{t('cuaDriverPermScreenRecording')}</span>
              </span>
              <button
                type="button"
                onClick={() => void openOrRequestPermission('screen')}
                className="inline-flex items-center gap-1 text-accent hover:underline"
              >
                <span>{t('cuaDriverOpenSettings')}</span>
                <ExternalLink className="h-3 w-3" />
              </button>
            </div>
            <p className="text-[11px] leading-5 text-ds-muted">{t('cuaDriverMacSingleGrantHint')}</p>
          </div>
        ) : isWin ? (
          <p className="text-[11px] leading-5 text-ds-muted">{perms?.guidance || t('cuaDriverWindowsReadyHint')}</p>
        ) : (
          <p className="text-[11px] leading-5 text-ds-muted">{perms?.guidance || t('cuaDriverCheckingPermissions')}</p>
        )}
      </div>

      {/* 3. Execution Policy & Visual Feedback */}
      <div className="space-y-3 rounded-xl border border-ds-border bg-ds-card p-3">
        <h4 className="text-[12px] font-semibold text-ds-ink">{t('cuaDriverSafetyPolicyTitle')}</h4>

        <div className="grid gap-2 sm:grid-cols-2">
          <div className="space-y-1">
            <span className="block text-ds-muted">{t('cuaDriverExecutionModeLabel')}</span>
            <AccessibleSelect
              ariaLabel={t('cuaDriverExecutionModeLabel')}
              testId="cua-driver-execution-mode"
              value={executionMode}
              disabled={busy}
              className="h-8 w-full text-[12px]"
              options={[
                { value: 'observe', label: t('cuaDriverModeObserve') },
                { value: 'act', label: t('cuaDriverModeAct') }
              ]}
              onChange={(next) => setExecutionMode(next as CuaDriverExecutionMode)}
            />
          </div>
          <div className="space-y-1">
            <span className="block text-ds-muted">{t('cuaDriverDeliveryLabel')}</span>
            <AccessibleSelect
              ariaLabel={t('cuaDriverDeliveryLabel')}
              testId="cua-driver-delivery-preference"
              value={deliveryPreference}
              disabled={busy}
              className="h-8 w-full text-[12px]"
              options={[
                { value: 'foreground', label: t('cuaDriverDeliveryForeground') },
                { value: 'smart_background', label: t('cuaDriverDeliverySmart') },
                { value: 'background_first', label: t('cuaDriverDeliveryBackground') }
              ]}
              onChange={(next) => setDeliveryPreference(next as CuaDriverDeliveryPreference)}
            />
          </div>
        </div>

        <label className="flex items-start gap-2 cursor-pointer">
          <input type="checkbox" className="mt-0.5" checked={showVisualOverlay} disabled={busy} onChange={(e) => setShowVisualOverlay(e.target.checked)} />
          <span>{t('cuaDriverShowVisualOverlay')}</span>
        </label>
        <label className="flex items-start gap-2 cursor-pointer">
          <input type="checkbox" className="mt-0.5" checked={showLivePreview} disabled={busy} onChange={(e) => setShowLivePreview(e.target.checked)} />
          <span>{t('cuaDriverShowLivePreview')}</span>
        </label>

        <label className="block space-y-1">
          <span className="text-ds-muted">{t('cuaDriverBlockedAppsLabel')}</span>
          <textarea
            className="min-h-16 w-full rounded-lg border border-ds-border bg-ds-main px-2.5 py-1.5 font-mono text-[11px] text-ds-ink"
            value={blockedAppsText}
            disabled={busy}
            placeholder={zh ? '每行输入应用名称或 Bundle ID（内置已永久保护 RailWise AI 与密码管理器）' : 'One app name or bundle ID per line (RailWise AI and password managers are always protected)'}
            onChange={(e) => setBlockedAppsText(e.target.value)}
          />
        </label>

        <label className="flex items-center gap-2 pt-1 font-medium text-ds-ink cursor-pointer">
          <input type="checkbox" checked={enabled} disabled={busy} onChange={(e) => setEnabled(e.target.checked)} />
          <span>{t('cuaDriverEnable')}</span>
        </label>

        <div className="flex items-center justify-between gap-2 pt-1">
          <span className="inline-flex items-center gap-1 text-[11px] text-ds-muted">
            <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-accent" />
            {t('cuaDriverSelfGuardBadge')}
          </span>
          <button
            type="button"
            disabled={busy || !status}
            onClick={() => void run(save)}
            className="h-8 rounded-lg bg-accent px-3.5 font-semibold text-white transition hover:brightness-105 disabled:opacity-50"
          >
            {t('cuaDriverSave')}
          </button>
        </div>
      </div>

      {/* 4. Per-App Persistent Grants */}
      <div className="rounded-xl border border-ds-border bg-ds-card p-3 space-y-2">
        <div className="flex items-center justify-between">
          <h4 className="text-[12px] font-semibold text-ds-ink">{t('cuaDriverAppGrantsTitle')}</h4>
          <span className="text-[11px] text-ds-muted">{status?.appGrants.length ?? 0}</span>
        </div>
        {!status?.appGrants.length ? (
          <p className="text-[11px] leading-5 text-ds-muted">{t('cuaDriverAppGrantsEmpty')}</p>
        ) : (
          <ul className="divide-y divide-ds-border-muted">
            {status.appGrants.map((grant) => {
              const iconSrc = grant.executablePath ? appIcons[grant.executablePath] : null
              return (
                <li key={grant.appId} className="flex items-center justify-between gap-2 py-2">
                  <div className="flex min-w-0 items-center gap-2">
                    {iconSrc ? (
                      <img src={iconSrc} alt="" className="h-6 w-6 shrink-0 rounded" />
                    ) : (
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded bg-ds-subtle text-ds-muted">
                        <Monitor className="h-3.5 w-3.5" />
                      </span>
                    )}
                    <div className="min-w-0">
                      <p className="truncate font-medium text-ds-ink">{grant.displayName}</p>
                      <p className="truncate font-mono text-[10px] text-ds-muted">{grant.appId}</p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <AccessibleSelect
                      ariaLabel={`${grant.displayName} permission`}
                      value={grant.decision}
                      disabled={busy}
                      align="end"
                      className="h-7 min-w-[92px] text-[11px]"
                      options={[
                        { value: 'allow_observe', label: t('cuaDriverGrantObserve') },
                        { value: 'allow_act', label: t('cuaDriverGrantAct') },
                        { value: 'deny', label: t('cuaDriverGrantDeny') }
                      ]}
                      onChange={(next) => void updateGrantDecision(grant.appId, grant.displayName, grant.executablePath, next as CuaAppGrantDecision)}
                    />
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={t('cuaDriverGrantRevoke')}
                      onClick={() => void revokeGrant(grant.appId)}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-ds-border text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      {message ? <p role="alert" className="whitespace-pre-wrap break-words text-ds-muted">{message}</p> : null}
      <TechnicalDetails detail={detail} />
      <CuaSetupWizardModal
        open={wizardOpen}
        onClose={() => setWizardOpen(false)}
        onReadyChanged={(next) => {
          apply({ ok: true, status: next })
          void onChanged?.()
        }}
      />
    </section>
  )
}
