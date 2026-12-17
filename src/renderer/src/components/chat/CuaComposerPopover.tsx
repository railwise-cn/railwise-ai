import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Eye,
  Keyboard,
  Loader2,
  Monitor,
  MousePointer2,
  RefreshCw,
  RotateCcw,
  Wrench
} from 'lucide-react'
import type {
  CuaDriverDeliveryPreference,
  CuaDriverPermissionPane,
  CuaDriverSelfTestResult,
  ManagedCuaDriverStatus
} from '@shared/managed-cua-driver'

type Props = {
  open: boolean
  status?: ManagedCuaDriverStatus
  onClose: () => void
  onStatusChanged: (status: ManagedCuaDriverStatus) => void
  onOpenPermissionGuide: () => void
}

export function CuaComposerPopover({
  open,
  status,
  onClose,
  onStatusChanged,
  onOpenPermissionGuide
}: Props): ReactElement | null {
  const { i18n } = useTranslation('common')
  const zh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('zh')
  const panelRef = useRef<HTMLDivElement | null>(null)
  const [busy, setBusy] = useState(false)
  const [testing, setTesting] = useState(false)
  const [selfTest, setSelfTest] = useState<CuaDriverSelfTestResult | null>(null)
  const [errorMsg, setErrorMsg] = useState('')

  const refresh = useCallback(async (): Promise<ManagedCuaDriverStatus | undefined> => {
    try {
      const res = await window.workwise?.diagnoseCuaDriver?.()
      if (res?.status) {
        onStatusChanged(res.status)
        return res.status
      }
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : String(error))
    }
    return undefined
  }, [onStatusChanged])

  // Refresh status on open.
  useEffect(() => {
    if (!open) return
    setErrorMsg('')
    void refresh()
  }, [open, refresh])

  // Close on Escape or outside click.
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    const onPointerDown = (event: MouseEvent): void => {
      const target = event.target as Node | null
      if (panelRef.current && target && !panelRef.current.contains(target)) {
        // Ignore clicks on the toggle button itself so its click handler toggles cleanly.
        if (target instanceof Element && target.closest('[data-testid="composer-cua-setup-btn"]')) {
          return
        }
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('mousedown', onPointerDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('mousedown', onPointerDown)
    }
  }, [open, onClose])

  if (!open) return null

  const isMac = status
    ? status.permissions.platform === 'darwin'
    : typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || navigator.userAgent)
  const permsReady = !isMac || Boolean(status?.permissions.ready)
  const accOk = !isMac || status?.permissions.accessibility === 'granted'
  const scrOk = !isMac || status?.permissions.screenRecording === 'granted'
  const isReady = Boolean(status?.enabled && status.state === 'ready')
  const mode: 'background' | 'foreground' =
    status?.deliveryPreference === 'smart_background' || status?.deliveryPreference === 'background_first'
      ? 'background'
      : 'foreground'

  const handleToggleEnabled = async (): Promise<void> => {
    if (busy) return
    if (!permsReady) {
      onClose()
      onOpenPermissionGuide()
      return
    }
    setBusy(true)
    setErrorMsg('')
    try {
      const current = status ?? (await refresh())
      if (!current) return
      const nextEnabled = !current.enabled
      const res = nextEnabled && window.workwise?.completeCuaDriverSetup
        ? await window.workwise.completeCuaDriverSetup()
        : await window.workwise.configureCuaDriver({
            enabled: nextEnabled,
            source: current.source,
            executionMode: nextEnabled ? 'act' : current.executionMode,
            deliveryPreference: current.deliveryPreference || 'foreground',
            showVisualOverlay: current.showVisualOverlay,
            showLivePreview: current.showLivePreview,
            blockedAppIds: current.blockedAppIds,
            expectedRevision: current.revision
          })
      if (res?.status) onStatusChanged(res.status)
      if (!res?.ok && res?.message) setErrorMsg(res.message)
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const handleModeChange = async (nextPref: CuaDriverDeliveryPreference): Promise<void> => {
    if (busy || !status) return
    if (status.deliveryPreference === nextPref && status.executionMode !== 'observe') return
    setBusy(true)
    setErrorMsg('')
    try {
      const res = await window.workwise.configureCuaDriver({
        enabled: status.enabled,
        source: status.source,
        executionMode: status.executionMode === 'observe' && status.enabled ? 'act' : status.executionMode,
        deliveryPreference: nextPref,
        showVisualOverlay: true,
        showLivePreview: true,
        blockedAppIds: status.blockedAppIds,
        expectedRevision: status.revision
      })
      if (res?.status) onStatusChanged(res.status)
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const handleEnableActMode = async (): Promise<void> => {
    if (busy || !status) return
    setBusy(true)
    setErrorMsg('')
    try {
      const res = await window.workwise.configureCuaDriver({
        enabled: true,
        source: status.source,
        executionMode: 'act',
        deliveryPreference: status.deliveryPreference || 'foreground',
        showVisualOverlay: status.showVisualOverlay,
        showLivePreview: status.showLivePreview,
        blockedAppIds: status.blockedAppIds,
        expectedRevision: status.revision
      })
      if (res?.status) onStatusChanged(res.status)
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const handleGrantPermission = async (pane: CuaDriverPermissionPane): Promise<void> => {
    setErrorMsg('')
    try {
      if (window.workwise?.openCuaDriverDragHelper) {
        await window.workwise.openCuaDriverDragHelper(pane)
        return
      }
      if (window.workwise?.requestCuaDriverPermission) {
        await window.workwise.requestCuaDriverPermission(pane)
      } else {
        await window.workwise?.openCuaDriverPermissionSettings?.(pane)
      }
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : String(error))
    }
  }

  const handleRunSelfTest = async (): Promise<void> => {
    if (testing || !window.workwise?.runCuaDriverSelfTest) return
    setTesting(true)
    setErrorMsg('')
    try {
      const result = await window.workwise.runCuaDriverSelfTest()
      setSelfTest(result)
      await refresh()
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : String(error))
    } finally {
      setTesting(false)
    }
  }

  const handleRelaunch = async (): Promise<void> => {
    await window.workwise?.relaunchForCuaDriverPermissions?.()
  }

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label={zh ? '电脑操控快捷设置' : 'Computer Use controls'}
      data-testid="cua-composer-popover"
      className="ds-no-drag absolute bottom-full left-0 z-40 mb-2 w-[348px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-2xl border border-ds-border bg-ds-card shadow-[0_14px_38px_rgba(15,23,42,0.16)]"
    >
      {/* Header + Master Toggle */}
      <div className="flex items-center justify-between gap-3 border-b border-ds-border-muted px-3.5 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
            isReady
              ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
              : !permsReady
                ? 'bg-amber-500/12 text-amber-600 dark:text-amber-400'
                : 'bg-ds-subtle text-ds-muted'
          }`}>
            <Monitor className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="text-[13px] font-semibold text-ds-ink">
                {zh ? '电脑操控' : 'Computer Use'}
              </span>
              <span className={`inline-flex items-center rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                isReady
                  ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                  : !permsReady
                    ? 'bg-amber-500/12 text-amber-700 dark:text-amber-300'
                    : 'bg-ds-subtle text-ds-muted'
              }`}>
                {isReady
                  ? (zh ? '已就绪' : 'Ready')
                  : !permsReady
                    ? (zh ? '需系统授权' : 'Needs access')
                    : (zh ? '已关闭' : 'Off')}
              </span>
            </div>
            <p className="truncate text-[11px] text-ds-muted">
              {zh ? '原生操控桌面应用 · 内置驱动免下载' : 'Native desktop control · Bundled driver'}
            </p>
          </div>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={isReady}
          aria-label={zh ? '切换电脑操控开关' : 'Toggle Computer Use'}
          data-testid="cua-popover-toggle"
          disabled={busy}
          onClick={() => void handleToggleEnabled()}
          className={`relative inline-flex h-6 w-10 shrink-0 items-center rounded-full p-0.5 transition disabled:opacity-50 ${
            isReady ? 'bg-emerald-500' : 'bg-ds-border'
          }`}
        >
          <span
            className={`h-5 w-5 rounded-full bg-white shadow-sm transition-transform ${
              isReady ? 'translate-x-4' : 'translate-x-0'
            }`}
          />
        </button>
      </div>

      <div className="space-y-3 p-3.5 text-[12px]">
        {isReady && status?.executionMode === 'observe' ? (
          <div
            data-testid="cua-popover-observe-only-banner"
            className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-2.5 py-2 text-[11.5px]"
          >
            <div className="flex min-w-0 items-center gap-1.5 text-amber-800 dark:text-amber-200">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
              <span className="truncate">
                {zh ? '当前为只读观察模式，暂不能点击桌面' : 'Observe-only mode: desktop actions paused'}
              </span>
            </div>
            <button
              type="button"
              disabled={busy}
              data-testid="cua-popover-enable-act-btn"
              onClick={() => void handleEnableActMode()}
              className="inline-flex h-6 shrink-0 items-center rounded-md bg-amber-600 px-2 text-[11px] font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
            >
              {zh ? '开启操控' : 'Enable Act'}
            </button>
          </div>
        ) : null}

        {/* Mode selector: Background vs Foreground Live Cursor */}
        <div className="space-y-1.5">
          <div className="text-[11px] font-medium text-ds-muted">
            {zh ? '操控方式' : 'Control Mode'}
          </div>
          <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-ds-subtle p-1">
            <button
              type="button"
              disabled={busy}
              data-testid="cua-mode-foreground"
              onClick={() => void handleModeChange('foreground')}
              className={`flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11.5px] font-medium transition ${
                mode === 'foreground'
                  ? 'bg-ds-card text-ds-ink shadow-xs'
                  : 'text-ds-muted hover:text-ds-ink'
              }`}
            >
              <MousePointer2 className="h-3.5 w-3.5 shrink-0" />
              <span>{zh ? '前台直操（推荐）' : 'Foreground'}</span>
            </button>
            <button
              type="button"
              disabled={busy}
              data-testid="cua-mode-background"
              onClick={() => void handleModeChange('smart_background')}
              className={`flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11.5px] font-medium transition ${
                mode === 'background'
                  ? 'bg-ds-card text-ds-ink shadow-xs'
                  : 'text-ds-muted hover:text-ds-ink'
              }`}
            >
              <Eye className="h-3.5 w-3.5 shrink-0" />
              <span>{zh ? '后台静默' : 'Background'}</span>
            </button>
          </div>
          <p className="text-[11px] leading-4 text-ds-muted">
            {mode === 'foreground'
              ? (zh ? '像真人一样直接操控前台桌面，主窗口自动避让；屏幕顶部显示可随时点击的「回到应用 / 停止接管 / ×」悬浮条。' : 'Operates the live desktop like a human while auto-tucking RailWise. Click Restore / Stop / × on the top HUD bar anytime.')
              : (zh ? '高级选项：尽量在后台操作原生控件，并在聊天栏查看实时画面镜像（部分画布/Win11 应用需前台）。' : 'Advanced: keeps native app actions in the background with a chat preview mirror.')}
          </p>
        </div>

        {/* macOS 2-row compact permissions checklist */}
        {isMac ? (
          <div className="space-y-1.5 rounded-xl border border-ds-border-muted bg-ds-subtle/70 p-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[11.5px]">
                {accOk ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                )}
                <span className="font-medium text-ds-ink">{zh ? '辅助功能' : 'Accessibility'}</span>
                <span className="text-[11px] text-ds-muted">{zh ? '鼠标键盘' : 'Input'}</span>
              </div>
              {accOk ? (
                <span className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                  {zh ? '已开启' : 'Granted'}
                </span>
              ) : (
                <button
                  type="button"
                  data-testid="cua-popover-grant-accessibility"
                  onClick={() => void handleGrantPermission('accessibility')}
                  className="inline-flex h-6 items-center gap-1 rounded-md bg-accent px-2 text-[11px] font-semibold text-white hover:brightness-105"
                >
                  <ExternalLink className="h-3 w-3" />
                  <span>{zh ? '去授权' : 'Grant'}</span>
                </button>
              )}
            </div>

            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[11.5px]">
                {scrOk ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                )}
                <span className="font-medium text-ds-ink">{zh ? '屏幕录制' : 'Screen Recording'}</span>
                <span className="text-[11px] text-ds-muted">{zh ? '界面识别' : 'Vision'}</span>
              </div>
              {scrOk ? (
                <span className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                  {zh ? '已开启' : 'Granted'}
                </span>
              ) : (
                <button
                  type="button"
                  data-testid="cua-popover-grant-screen"
                  onClick={() => void handleGrantPermission('screen')}
                  className="inline-flex h-6 items-center gap-1 rounded-md bg-accent px-2 text-[11px] font-semibold text-white hover:brightness-105"
                >
                  <ExternalLink className="h-3 w-3" />
                  <span>{zh ? '去授权' : 'Grant'}</span>
                </button>
              )}
            </div>
          </div>
        ) : null}

        {/* Live self-test status strip */}
        <div className="flex items-center justify-between gap-2 rounded-xl border border-ds-border-muted bg-ds-card px-2.5 py-2">
          <div className="flex min-w-0 flex-1 items-center gap-2 text-[11.5px]">
            {testing ? (
              <>
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-accent" />
                <span className="truncate text-ds-muted">
                  {zh ? '正在实测驱动连接与权限…' : 'Testing live driver connection…'}
                </span>
              </>
            ) : selfTest ? (
              selfTest.ok ? (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  <span className="truncate font-medium text-emerald-700 dark:text-emerald-300">
                    {zh
                      ? `已连通${selfTest.appCount ? ` · 识别 ${selfTest.appCount} 个应用` : ''}`
                      : `Connected${selfTest.appCount ? ` · ${selfTest.appCount} apps` : ''}`}
                  </span>
                </>
              ) : (
                <>
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                  <span className="truncate text-amber-800 dark:text-amber-200">
                    {selfTest.screenRecordingNeedsRestart
                      ? (zh ? '需重启 RailWise AI 使屏幕录制生效' : 'Restart required for Screen Recording')
                      : (zh ? '权限未生效，请检查系统设置' : 'Permissions not active yet')}
                  </span>
                </>
              )
            ) : (
              <span className="truncate text-ds-muted">
                {zh ? '检测桌面操控实时连通性' : 'Check live desktop control connection'}
              </span>
            )}
          </div>

          {selfTest?.screenRecordingNeedsRestart ? (
            <button
              type="button"
              onClick={() => void handleRelaunch()}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-amber-600 px-2 text-[11px] font-semibold text-white hover:bg-amber-700"
            >
              <RotateCcw className="h-3 w-3" />
              <span>{zh ? '重启生效' : 'Restart'}</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={testing}
              data-testid="cua-popover-selftest-btn"
              onClick={() => void handleRunSelfTest()}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-ds-border bg-ds-subtle px-2 text-[11px] font-medium text-ds-ink transition hover:bg-ds-hover disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${testing ? 'animate-spin' : ''}`} />
              <span>{zh ? '连接检测' : 'Test'}</span>
            </button>
          )}
        </div>

        {errorMsg ? (
          <p role="alert" className="rounded-lg border border-red-500/30 bg-red-500/8 px-2.5 py-1.5 text-[11px] text-red-700 dark:text-red-300">
            {errorMsg}
          </p>
        ) : null}
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between gap-2 border-t border-ds-border-muted bg-ds-subtle/60 px-3.5 py-2 text-[11px] text-ds-muted">
        <span className="inline-flex items-center gap-1">
          <Keyboard className="h-3 w-3 shrink-0" />
          <span>
            {zh
              ? (isMac ? '顶部停止按钮或 Cmd+Shift+Esc 急停' : '顶部停止按钮或 Ctrl+Shift+Backspace 急停')
              : (isMac ? 'Top Stop pill or Cmd+Shift+Esc' : 'Top Stop pill or Ctrl+Shift+Backspace')}
          </span>
        </span>
        <button
          type="button"
          data-testid="cua-popover-open-guide-btn"
          onClick={() => {
            onClose()
            onOpenPermissionGuide()
          }}
          className="inline-flex items-center gap-1 font-medium text-accent hover:underline"
        >
          <Wrench className="h-3 w-3" />
          <span>{zh ? '授权向导' : 'Setup Guide'}</span>
        </button>
      </div>
    </div>
  )
}
