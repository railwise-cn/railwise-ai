import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Download,
  ExternalLink,
  FolderOpen,
  GripVertical,
  Keyboard,
  Loader2,
  Monitor,
  MousePointerClick,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Wrench,
  X
} from 'lucide-react'
import type {
  CuaDriverPermissionPane,
  CuaDriverSelfTestResult,
  ManagedCuaDriverStatus
} from '@shared/managed-cua-driver'
import railwiseDockIcon from '../../../../asset/img/workwise_dock.png'

export const CUA_WIZARD_RESUME_STORAGE_KEY = 'railwise:cua-wizard-resume-step'

type WizardStep = 'install' | 'accessibility' | 'screen' | 'selftest'

type Props = {
  open: boolean
  onClose: () => void
  initialStatus?: ManagedCuaDriverStatus
  onReadyChanged?: (status: ManagedCuaDriverStatus) => void
}

function resolveInitialStep(status: ManagedCuaDriverStatus | undefined): WizardStep {
  if (!status) return 'install'
  const installed = Boolean(status.executablePath && status.state !== 'not_installed' && status.state !== 'error')
  if (!installed) return 'install'
  if (status.permissions.platform === 'darwin') {
    if (status.permissions.accessibility !== 'granted') return 'accessibility'
    if (status.permissions.screenRecording !== 'granted') return 'screen'
  }
  return 'selftest'
}

export function CuaSetupWizardModal({ open, onClose, initialStatus, onReadyChanged }: Props): ReactElement | null {
  const { t, i18n } = useTranslation('common')
  const zh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('zh')
  const [status, setStatus] = useState<ManagedCuaDriverStatus | undefined>(initialStatus)
  const [step, setStep] = useState<WizardStep>('install')
  const [busy, setBusy] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const [openedPaneAt, setOpenedPaneAt] = useState<number | null>(null)
  const [showTroubleshoot, setShowTroubleshoot] = useState(false)
  const [selfTest, setSelfTest] = useState<CuaDriverSelfTestResult | null>(null)
  const [selfTesting, setSelfTesting] = useState(false)
  const [dragActive, setDragActive] = useState(false)
  const autoTestedRef = useRef(false)
  const onReadyChangedRef = useRef(onReadyChanged)
  onReadyChangedRef.current = onReadyChanged
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  const setGuidePinned = useCallback(async (nextPinned: boolean): Promise<void> => {
    try {
      await window.workwise?.setCuaDriverGuidePinned?.(nextPinned)
    } catch { /* ignore headless */ }
  }, [])

  const handleClose = useCallback((): void => {
    void setGuidePinned(false)
    void window.workwise?.closeCuaDriverDragHelper?.()
    onCloseRef.current()
  }, [setGuidePinned])

  // Ensure window always unpins on unmount or when closed.
  useEffect(() => {
    if (!open) {
      void setGuidePinned(false)
      return
    }
    return () => {
      void window.workwise?.setCuaDriverGuidePinned?.(false)
    }
  }, [open, setGuidePinned])

  // Keyboard Escape closes the modal.
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') handleClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, handleClose])

  const refreshStatus = useCallback(async (advanceStep = false): Promise<ManagedCuaDriverStatus | undefined> => {
    try {
      const res = await window.workwise?.diagnoseCuaDriver?.()
      if (!res) return undefined
      setStatus(res.status)
      onReadyChangedRef.current?.(res.status)
      if (advanceStep) {
        setStep(resolveInitialStep(res.status))
      }
      return res.status
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : String(error))
      return undefined
    }
  }, [])

  // Initial load on open (strictly triggered on open transition, never reset by parent re-renders).
  const initialStatusRef = useRef(initialStatus)
  initialStatusRef.current = initialStatus
  useEffect(() => {
    if (!open) return
    let cancelled = false
    if (initialStatusRef.current) {
      setStatus((prev) => prev ?? initialStatusRef.current)
    }
    setErrorMsg('')
    setSelfTest(null)
    setShowTroubleshoot(false)
    setOpenedPaneAt(null)
    autoTestedRef.current = false
    let resumeStep: WizardStep | null = null
    try {
      const saved = window.localStorage.getItem(CUA_WIZARD_RESUME_STORAGE_KEY)
      if (saved === 'selftest' || saved === 'screen' || saved === 'accessibility') {
        resumeStep = saved
        window.localStorage.removeItem(CUA_WIZARD_RESUME_STORAGE_KEY)
      }
    } catch { /* ignore storage restrictions */ }
    void refreshStatus(false).then((loaded) => {
      if (cancelled || !loaded) return
      const computed = resolveInitialStep(loaded)
      if (resumeStep === 'selftest' && computed === 'selftest') {
        setStep('selftest')
      } else {
        setStep(computed)
      }
    })
    return () => { cancelled = true }
  }, [open, refreshStatus])

  // Poll macOS permissions every 1.2s while on Step 2 or Step 3 so dragging the icon
  // into System Settings immediately flips green and advances automatically.
  const isMac = status
    ? status.permissions.platform === 'darwin'
    : typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || navigator.userAgent)
  useEffect(() => {
    if (!open || !isMac || (step !== 'accessibility' && step !== 'screen')) return
    const timer = window.setInterval(() => {
      void window.workwise?.checkCuaDriverPermissions?.(false).then((perms) => {
        setStatus((prev) => (prev ? { ...prev, permissions: perms } : prev))
        if (step === 'accessibility' && perms.accessibility === 'granted') {
          setOpenedPaneAt(null)
          setShowTroubleshoot(false)
          void refreshStatus(false)
          setStep(perms.screenRecording === 'granted' ? 'selftest' : 'screen')
        } else if (step === 'screen' && perms.screenRecording === 'granted') {
          setOpenedPaneAt(null)
          setShowTroubleshoot(false)
          void setGuidePinned(false)
          void refreshStatus(false)
          setStep('selftest')
        }
      }).catch(() => undefined)
    }, 1200)
    return () => window.clearInterval(timer)
  }, [open, isMac, step, refreshStatus, setGuidePinned])

  // If the user opened System Settings and 5s later the permission still hasn't flipped,
  // gently surface the stale-TCC reset & Finder fallback tools.
  useEffect(() => {
    if (!openedPaneAt || (step !== 'accessibility' && step !== 'screen')) return
    const timer = window.setTimeout(() => setShowTroubleshoot(true), 5000)
    return () => window.clearTimeout(timer)
  }, [openedPaneAt, step])

  const executeSelfTest = useCallback(async (): Promise<void> => {
    if (!window.workwise?.runCuaDriverSelfTest) return
    setSelfTesting(true)
    setErrorMsg('')
    try {
      const result = await window.workwise.runCuaDriverSelfTest()
      setSelfTest(result)
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : String(error))
    } finally {
      setSelfTesting(false)
    }
  }, [])

  // Auto-run real subprocess self-test upon reaching Step 4.
  useEffect(() => {
    if (!open || step !== 'selftest' || autoTestedRef.current) return
    autoTestedRef.current = true
    void setGuidePinned(false)
    void executeSelfTest()
  }, [open, step, executeSelfTest, setGuidePinned])

  if (!open) return null

  const dragTarget = status?.permissions.dragTarget
  const installed = Boolean(status?.executablePath && status.state !== 'not_installed' && status.state !== 'error')
  const accessibilityOk = !isMac || status?.permissions.accessibility === 'granted'
  const screenOk = !isMac || status?.permissions.screenRecording === 'granted'

  const handleInstall = async (): Promise<void> => {
    setBusy(true)
    setErrorMsg('')
    try {
      const res = await window.workwise.installCuaDriver()
      setStatus(res.status)
      onReadyChanged?.(res.status)
      if (!res.ok) {
        setErrorMsg(res.message || res.status.message || t('cuaWizardInstallFailed'))
        return
      }
      setStep(resolveInitialStep(res.status))
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const handleRequestPermission = async (pane: CuaDriverPermissionPane): Promise<void> => {
    setErrorMsg('')
    setOpenedPaneAt(Date.now())
    // Never pin the large main window above System Settings; instead open System Settings
    // cleanly in front and float a compact 344x304 side-car drag helper beside it.
    await setGuidePinned(false)
    try {
      if (window.workwise?.openCuaDriverDragHelper) {
        await window.workwise.openCuaDriverDragHelper(pane)
        return
      }
      const perms = window.workwise.requestCuaDriverPermission
        ? await window.workwise.requestCuaDriverPermission(pane)
        : (await window.workwise.openCuaDriverPermissionSettings(pane), await window.workwise.checkCuaDriverPermissions(false))
      setStatus((prev) => (prev ? { ...prev, permissions: perms } : prev))
      if (pane === 'accessibility' && perms.accessibility === 'granted') {
        setStep(perms.screenRecording === 'granted' ? 'selftest' : 'screen')
      } else if (pane === 'screen' && perms.screenRecording === 'granted') {
        setStep('selftest')
      }
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : String(error))
    }
  }

  const handleResetPermission = async (pane: CuaDriverPermissionPane): Promise<void> => {
    if (!window.workwise?.resetCuaDriverMacPermission) return
    setBusy(true)
    setErrorMsg('')
    try {
      await setGuidePinned(false)
      const perms = await window.workwise.resetCuaDriverMacPermission(pane)
      setStatus((prev) => (prev ? { ...prev, permissions: perms } : prev))
      if (window.workwise?.openCuaDriverDragHelper) {
        await window.workwise.openCuaDriverDragHelper(pane)
      }
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const handleRelaunch = async (): Promise<void> => {
    try {
      window.localStorage.setItem(CUA_WIZARD_RESUME_STORAGE_KEY, 'selftest')
    } catch { /* ignore */ }
    await setGuidePinned(false)
    await window.workwise?.relaunchForCuaDriverPermissions?.()
  }

  const handleFinishEnable = async (): Promise<void> => {
    setBusy(true)
    setErrorMsg('')
    try {
      const res = window.workwise.completeCuaDriverSetup
        ? await window.workwise.completeCuaDriverSetup()
        : await window.workwise.configureCuaDriver({
            enabled: true,
            source: status?.source ?? 'managed',
            executionMode: 'act',
            deliveryPreference: status?.deliveryPreference ?? 'smart_background',
            showVisualOverlay: status?.showVisualOverlay ?? true,
            showLivePreview: status?.showLivePreview ?? true,
            blockedAppIds: status?.blockedAppIds ?? [],
            expectedRevision: status?.revision ?? 0
          })
      setStatus(res.status)
      onReadyChanged?.(res.status)
      if (!res.ok) {
        setErrorMsg(res.message || res.status.message || '')
        return
      }
      handleClose()
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const stepsMeta: Array<{ id: WizardStep; label: string; done: boolean }> = isMac
    ? installed
      ? [
          { id: 'accessibility', label: zh ? '1. 辅助功能' : '1. Accessibility', done: accessibilityOk },
          { id: 'screen', label: zh ? '2. 屏幕录制' : '2. Screen', done: screenOk },
          { id: 'selftest', label: zh ? '3. 自检启用' : '3. Verify', done: Boolean(selfTest?.ok && status?.enabled) }
        ]
      : [
          { id: 'install', label: zh ? '1. 安装驱动' : '1. Driver', done: installed },
          { id: 'accessibility', label: zh ? '2. 辅助功能' : '2. Accessibility', done: accessibilityOk },
          { id: 'screen', label: zh ? '3. 屏幕录制' : '3. Screen', done: screenOk },
          { id: 'selftest', label: zh ? '4. 自检启用' : '4. Verify', done: Boolean(selfTest?.ok && status?.enabled) }
        ]
    : installed
      ? [{ id: 'selftest', label: zh ? '1. 自检启用' : '1. Verify', done: Boolean(selfTest?.ok && status?.enabled) }]
      : [
          { id: 'install', label: zh ? '1. 安装驱动' : '1. Driver', done: installed },
          { id: 'selftest', label: zh ? '2. 自检启用' : '2. Verify', done: Boolean(selfTest?.ok && status?.enabled) }
        ]

  const renderMacDragPermissionStep = (pane: CuaDriverPermissionPane): ReactElement => {
    const isAccessibility = pane === 'accessibility'
    const granted = isAccessibility ? accessibilityOk : screenOk
    const paneTitle = isAccessibility
      ? (zh ? '授予「辅助功能」权限（控制鼠标与键盘）' : 'Grant Accessibility (Mouse & Keyboard)')
      : (zh ? '授予「屏幕录制」权限（识别窗口与按钮）' : 'Grant Screen Recording (Window Vision)')
    const paneSubtitle = isAccessibility
      ? (zh
          ? '点下方按钮后，系统设置会直接置前显示，屏幕右侧同步浮出小巧的拖入卡片（绝不遮挡系统设置）；把卡片里的应用图标拖进系统设置列表并打开开关即可。'
          : 'Click below to open System Settings in front alongside a compact floating drag card on the right—never covering System Settings.')
      : (zh
          ? '点下方按钮打开「屏幕与系统音频录制」，从右侧小卡片把应用图标拖进列表并打开开关，勾选后点重启立即生效。'
          : 'Click below to open Screen Recording alongside the compact floating drag card, drag the icon in, toggle it on, and restart to apply.')
    const targetPathHint = isAccessibility
      ? (zh ? '隐私与安全性 → 辅助功能' : 'Privacy & Security → Accessibility')
      : (zh ? '隐私与安全性 → 屏幕与系统音频录制' : 'Privacy & Security → Screen Recording')

    return (
      <div className="space-y-4">
        <div className="space-y-1">
          <h3 className="text-[14px] font-semibold text-ds-ink">{paneTitle}</h3>
          <p className="text-[12px] leading-5 text-ds-muted">{paneSubtitle}</p>
        </div>

        {/* Native Drag-to-System-Settings Hero Stage */}
        <div className="rounded-xl border border-ds-border bg-ds-subtle p-4">
          <div className="grid items-center gap-3 sm:grid-cols-[1fr_auto_1fr]">
            {/* Left: Draggable native macOS App Tile */}
            <div
              draggable={Boolean(dragTarget?.supported)}
              data-testid={`cua-drag-tile-${pane}`}
              onDragStart={(event) => {
                event.preventDefault()
                setDragActive(true)
                window.workwise?.startCuaDriverAppDrag?.()
              }}
              onDragEnd={() => setDragActive(false)}
              className={`group flex items-center gap-3 rounded-xl border-2 border-dashed p-3 transition select-none ${
                dragTarget?.supported
                  ? dragActive
                    ? 'border-accent bg-accent/10 cursor-grabbing shadow-md'
                    : 'border-accent/60 bg-ds-card cursor-grab hover:border-accent hover:shadow-sm'
                  : 'border-ds-border bg-ds-card opacity-75'
              }`}
            >
              <GripVertical className="h-4 w-4 shrink-0 text-ds-faint group-hover:text-accent" />
              {(() => {
                const isRailWiseTarget = !dragTarget?.appName || /railwise/i.test(dragTarget.appName)
                const tileIconSrc = isRailWiseTarget ? railwiseDockIcon : dragTarget?.iconDataUrl
                if (tileIconSrc) {
                  return (
                    <img
                      src={tileIconSrc}
                      alt={dragTarget?.appName || 'RailWise AI.app'}
                      draggable={false}
                      className="h-10 w-10 shrink-0 rounded-xl shadow-xs pointer-events-none"
                    />
                  )
                }
                return (
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent/15 text-accent">
                    <Monitor className="h-5 w-5" />
                  </span>
                )
              })()}
              <div className="min-w-0">
                <p className="truncate text-[13px] font-semibold text-ds-ink">
                  {dragTarget?.appName || 'RailWise AI.app'}
                </p>
                <p className="text-[11px] font-medium text-accent">
                  {dragTarget?.supported
                    ? (zh ? '按住我，直接拖到系统设置' : 'Hold & drag to System Settings')
                    : (zh ? '点击下方在 Finder 中定位' : 'Use Reveal in Finder below')}
                </p>
              </div>
            </div>

            {/* Center: Visual drag direction */}
            <div className="flex flex-col items-center justify-center gap-1 text-ds-muted">
              <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-accent/12 text-accent">
                <ArrowRight className="h-4 w-4" />
              </span>
              <span className="text-[10px] font-medium whitespace-nowrap">
                {zh ? '拖入并开开关' : 'Drop & toggle'}
              </span>
            </div>

            {/* Right: Target macOS System Settings illustration */}
            <div className="min-w-0 rounded-xl border border-ds-border bg-ds-card p-3 space-y-2">
              <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-ds-muted">
                <span className="min-w-0 truncate">{targetPathHint}</span>
                {granted ? (
                  <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-emerald-600 dark:text-emerald-400">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    {zh ? '已授权' : 'Granted'}
                  </span>
                ) : (
                  <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-amber-600 dark:text-amber-400">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    {zh ? '等待授权' : 'Pending'}
                  </span>
                )}
              </div>
              <div className="flex items-center justify-between rounded-lg border border-ds-border-muted bg-ds-subtle px-2.5 py-1.5">
                <span className="truncate text-[12px] font-medium text-ds-ink">
                  {dragTarget?.appName?.replace(/\.app$/i, '') || 'RailWise AI'}
                </span>
                <span
                  aria-hidden="true"
                  className={`inline-flex h-4 w-7 items-center rounded-full p-0.5 transition ${
                    granted ? 'justify-end bg-emerald-500' : 'justify-start bg-ds-border'
                  }`}
                >
                  <span className="h-3 w-3 rounded-full bg-white shadow-sm" />
                </span>
              </div>
            </div>
          </div>

          <p className="mt-2.5 text-[11px] leading-4 text-ds-muted">
            {zh
              ? '说明：RailWise 托管的 CUA Driver 运行在 RailWise AI 签名权限链内，只需把 RailWise AI 拖入列表一次即可生效，无需单独寻找底层驱动文件。'
              : "Note: Managed CUA Driver inherits RailWise AI's signed macOS TCC trust chain—dragging RailWise AI.app once grants access without hunting for helper binaries."}
          </p>
        </div>

        {/* Primary CTA + Relaunch (for Screen Recording) */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            data-testid={`cua-open-settings-${pane}`}
            onClick={() => void handleRequestPermission(pane)}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[12.5px] font-semibold text-white transition hover:brightness-105 disabled:opacity-50"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            <span>
              {isAccessibility
                ? (zh ? '打开「辅助功能」并浮出右侧拖入小卡片' : 'Open Accessibility + Floating Drag Card')
                : (zh ? '打开「屏幕录制」并浮出右侧拖入小卡片' : 'Open Screen Recording + Floating Drag Card')}
            </span>
          </button>

          {!isAccessibility ? (
            <button
              type="button"
              disabled={busy}
              data-testid="cua-wizard-relaunch-btn"
              onClick={() => void handleRelaunch()}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-3 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover disabled:opacity-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>{zh ? '已勾选？立即重启使其生效' : 'Toggled on? Relaunch to apply'}</span>
            </button>
          ) : null}

          <button
            type="button"
            disabled={busy}
            onClick={() => void refreshStatus(true)}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-3 text-[12px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink disabled:opacity-50"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{zh ? '重新检测' : 'Re-check'}</span>
          </button>
        </div>

        {/* Stale TCC & Finder fallback strip */}
        <div className={`rounded-xl border p-3 space-y-2 transition ${
          showTroubleshoot
            ? 'border-amber-500/40 bg-amber-500/8'
            : 'border-ds-border-muted bg-ds-card'
        }`}>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
            <span className="font-medium text-ds-ink">
              {showTroubleshoot
                ? (zh ? '开关已打开但仍未变绿？通常是系统缓存了旧签名记录，点右侧一键修复：' : 'Already toggled on but still pending? Reset stale macOS TCC cache or reveal app:')
                : (zh ? '无法直接拖拽或遇到旧权限缓存失效？' : 'Need a fallback or stale permission cache fix?')}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void window.workwise?.revealCuaDriverAppInFinder?.()}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-ds-border bg-ds-subtle px-2 text-[11px] font-medium text-ds-ink hover:bg-ds-hover"
              >
                <FolderOpen className="h-3 w-3" />
                <span>{zh ? '在 Finder 中定位应用' : 'Reveal in Finder'}</span>
              </button>
              <button
                type="button"
                disabled={busy}
                data-testid={`cua-reset-tcc-${pane}`}
                onClick={() => void handleResetPermission(pane)}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/12 px-2 text-[11px] font-medium text-amber-800 hover:bg-amber-500/20 dark:text-amber-200"
              >
                <Wrench className="h-3 w-3" />
                <span>{zh ? '一键重置失效权限记录' : 'Reset stale TCC entry'}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={zh ? '首次启用电脑操控引导向导' : 'Computer Use Setup Wizard'}
      data-testid="cua-setup-wizard-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) handleClose()
      }}
    >
      <div className="w-full max-w-[650px] overflow-hidden rounded-2xl border border-ds-border bg-ds-card shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-ds-border px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-accent/15 text-accent">
              <Monitor className="h-4 w-4" />
            </span>
            <div>
              <h2 className="text-[14.5px] font-semibold text-ds-ink">
                {zh ? '启用电脑操控（CUA Driver）' : 'Set up Computer Use (CUA Driver)'}
              </h2>
              <p className="text-[11.5px] text-ds-muted">
                {zh ? '一次引导完成驱动安装、拖入系统权限与实机自检' : 'Install driver, drag-to-grant permissions, and verify live control'}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label={t('close')}
            onClick={handleClose}
            className="flex h-7 w-7 items-center justify-center rounded-lg text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Stepper */}
        <div className="flex flex-wrap items-center gap-1.5 border-b border-ds-border-muted bg-ds-subtle px-5 py-2.5">
          {stepsMeta.map((item) => {
            const active = step === item.id
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setStep(item.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition ${
                  active
                    ? 'bg-accent text-white shadow-xs'
                    : item.done
                      ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                      : 'text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
                }`}
              >
                {item.done && !active ? <CheckCircle2 className="h-3.5 w-3.5" /> : null}
                <span>{item.label}</span>
              </button>
            )
          })}
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          {step === 'install' ? (
            <div className="space-y-4">
              <div className="space-y-1">
                <h3 className="text-[14px] font-semibold text-ds-ink">
                  {zh ? '安装 MIT 托管驱动（cua-driver v0.83.0）' : 'Install Managed Driver (cua-driver v0.83.0)'}
                </h3>
                <p className="text-[12px] leading-5 text-ds-muted">
                  {zh
                    ? '采用严格 MIT 许可的原生 Rust 驱动（不占主安装包体积），通过 RailWise 镜像按需下载并执行 SHA-256 校验，使用原生无障碍树与 CGEvent 实现稳定操控。'
                    : 'Downloads and SHA-256 verifies the MIT-licensed native Rust driver (~44 MB) for reliable AX tree + CGEvent control.'}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                {installed ? (
                  <>
                    <span className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/12 px-3 py-1.5 text-[12px] font-medium text-emerald-700 dark:text-emerald-300">
                      <CheckCircle2 className="h-4 w-4" />
                      {zh ? `已安装 v${status?.version || '0.83.0'}` : `Installed v${status?.version || '0.83.0'}`}
                    </span>
                    <button
                      type="button"
                      onClick={() => setStep(isMac ? (accessibilityOk ? (screenOk ? 'selftest' : 'screen') : 'accessibility') : 'selftest')}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-4 text-[12.5px] font-semibold text-white hover:brightness-105"
                    >
                      <span>{zh ? '下一步：配置权限' : 'Next: Permissions'}</span>
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    data-testid="cua-wizard-install-btn"
                    onClick={() => void handleInstall()}
                    className="inline-flex h-9 items-center gap-2 rounded-lg bg-accent px-4 text-[12.5px] font-semibold text-white transition hover:brightness-105 disabled:opacity-50"
                  >
                    <Download className="h-4 w-4" />
                    <span>{busy ? (zh ? '正在下载并校验驱动…' : 'Downloading & verifying…') : (zh ? '一键下载并安装 CUA Driver' : 'Download & Install CUA Driver')}</span>
                  </button>
                )}
              </div>
            </div>
          ) : null}

          {step === 'accessibility' && isMac ? renderMacDragPermissionStep('accessibility') : null}
          {step === 'screen' && isMac ? renderMacDragPermissionStep('screen') : null}

          {step === 'selftest' ? (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-[14px] font-semibold text-ds-ink">
                    {zh ? '验证权限连通并开启电脑操控' : 'Verify & Enable Computer Use'}
                  </h3>
                  <p className="text-[12px] text-ds-muted">
                    {zh ? '自动检测「辅助功能」与「屏幕录制」是否已对底层操控生效。' : 'Automatically verifies Accessibility and Screen Recording access before enabling.'}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={selfTesting || busy}
                  onClick={() => void executeSelfTest()}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-ds-border bg-ds-subtle px-2.5 text-[11.5px] font-medium text-ds-ink hover:bg-ds-hover disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${selfTesting ? 'animate-spin' : ''}`} />
                  <span>{zh ? '重新检测' : 'Re-test'}</span>
                </button>
              </div>

              <div
                data-testid="cua-selftest-panel"
                className={`rounded-xl border p-4 space-y-3 text-[12px] transition ${
                  selfTesting
                    ? 'border-accent/35 bg-accent/5'
                    : selfTest?.ok
                      ? 'border-emerald-500/35 bg-emerald-500/8'
                      : selfTest
                        ? 'border-amber-500/40 bg-amber-500/8'
                        : 'border-ds-border bg-ds-subtle'
                }`}
              >
                {selfTesting ? (
                  <div className="flex items-center gap-3">
                    <Loader2 className="h-5 w-5 shrink-0 animate-spin text-accent" />
                    <div>
                      <p className="font-semibold text-ds-ink">
                        {zh ? '正在实机检测权限与桌面连通性…' : 'Verifying system permissions and desktop access…'}
                      </p>
                      <p className="mt-0.5 text-[11.5px] text-ds-muted">
                        {zh ? '通常只需 1–2 秒，正在检查辅助功能、屏幕录制与应用窗口识别。' : 'Checking Accessibility, Screen Recording, and desktop window enumeration…'}
                      </p>
                    </div>
                  </div>
                ) : selfTest ? (
                  <>
                    <div className="flex items-start gap-2.5">
                      {selfTest.ok ? (
                        <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      ) : (
                        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold text-ds-ink">
                          {selfTest.ok
                            ? (zh
                                ? `实机自检通过${selfTest.appCount ? ` · 已识别 ${selfTest.appCount} 个桌面应用` : ''}`
                                : `Verification passed${selfTest.appCount ? ` · ${selfTest.appCount} desktop apps detected` : ''}`)
                            : selfTest.screenRecordingNeedsRestart
                              ? (zh ? '屏幕录制权限需重启一次 RailWise AI 才能生效' : 'Restart RailWise AI once to activate Screen Recording')
                              : (zh ? '权限尚未完全生效，请核对下方两项状态' : 'Permissions are not active yet')}
                        </p>
                        <p className="mt-0.5 text-[11.5px] text-ds-muted">{selfTest.message}</p>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2 pt-0.5">
                      <div className={`flex items-center justify-between rounded-lg border px-3 py-2 text-[11.5px] ${
                        selfTest.accessibility
                          ? 'border-emerald-500/30 bg-ds-card text-emerald-700 dark:text-emerald-300'
                          : 'border-amber-500/35 bg-ds-card text-amber-700 dark:text-amber-300'
                      }`}>
                        <span className="font-medium">{zh ? '辅助功能（鼠标键盘）' : 'Accessibility'}</span>
                        <span className="font-semibold">{selfTest.accessibility ? (zh ? '已生效 ✓' : 'OK ✓') : (zh ? '未生效' : 'Missing')}</span>
                      </div>
                      <div className={`flex items-center justify-between rounded-lg border px-3 py-2 text-[11.5px] ${
                        selfTest.screenRecording
                          ? 'border-emerald-500/30 bg-ds-card text-emerald-700 dark:text-emerald-300'
                          : 'border-amber-500/35 bg-ds-card text-amber-700 dark:text-amber-300'
                      }`}>
                        <span className="font-medium">{zh ? '屏幕录制（画面识别）' : 'Screen Recording'}</span>
                        <span className="font-semibold">{selfTest.screenRecording ? (zh ? '已生效 ✓' : 'OK ✓') : (zh ? '未生效' : 'Missing')}</span>
                      </div>
                    </div>
                    {selfTest.screenRecordingNeedsRestart ? (
                      <div className="pt-1">
                        <button
                          type="button"
                          onClick={() => void handleRelaunch()}
                          className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-amber-600 px-3.5 text-[12px] font-semibold text-white hover:bg-amber-700"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          <span>{zh ? '立即重启 RailWise AI 使屏幕录制生效' : 'Relaunch RailWise AI to apply Screen Recording'}</span>
                        </button>
                      </div>
                    ) : null}
                  </>
                ) : (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-ds-muted">{zh ? '准备检测辅助功能与屏幕录制权限状态。' : 'Ready to verify Accessibility & Screen Recording.'}</span>
                    <button
                      type="button"
                      onClick={() => void executeSelfTest()}
                      className="inline-flex h-7 items-center gap-1 rounded-md bg-accent px-2.5 text-[11.5px] font-semibold text-white hover:brightness-105"
                    >
                      <span>{zh ? '开始检测' : 'Run Check'}</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Safety takeover cheatsheet (Skydive-inspired) */}
              <div className="grid gap-2 rounded-xl border border-ds-border-muted bg-ds-card p-3 text-[11.5px] text-ds-muted sm:grid-cols-3">
                <div className="flex items-start gap-1.5">
                  <Keyboard className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
                  <span>{zh ? (isMac ? 'Cmd+Shift+Esc / 双按 Esc 秒停' : 'Ctrl+Shift+Backspace / 双按 Esc 秒停') : (isMac ? 'Cmd+Shift+Esc / Esc×2 to stop' : 'Ctrl+Shift+Backspace / Esc×2 to stop')}</span>
                </div>
                <div className="flex items-start gap-1.5">
                  <MousePointerClick className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
                  <span>{zh ? '顶部「停止接管 / ×」随时中止' : 'Top Stop / × pill anytime'}</span>
                </div>
                <div className="flex items-start gap-1.5">
                  <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
                  <span>{zh ? '按应用首次确认 · 防自点保护' : 'Per-app approval · Self-click guard'}</span>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                {isMac && (!selfTest?.accessibility || !selfTest?.screenRecording) ? (
                  <button
                    type="button"
                    onClick={() => setStep(!selfTest?.accessibility ? 'accessibility' : 'screen')}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-ds-border bg-ds-subtle px-3.5 text-[12px] font-medium text-ds-ink hover:bg-ds-hover"
                  >
                    <span>{zh ? '返回拖入权限' : 'Back to Permissions'}</span>
                  </button>
                ) : null}
                <button
                  type="button"
                  disabled={busy || selfTesting || !installed || (isMac && !accessibilityOk)}
                  data-testid="cua-wizard-finish-btn"
                  onClick={() => void handleFinishEnable()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-4 text-[12.5px] font-semibold text-white transition hover:brightness-105 disabled:opacity-50"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>
                    {busy
                      ? (zh ? '正在启用…' : 'Enabling…')
                      : (zh ? '完成并启用电脑操控（智能模式）' : 'Finish & Enable Computer Use')}
                  </span>
                </button>
              </div>
            </div>
          ) : null}

          {errorMsg ? (
            <p role="alert" className="rounded-lg border border-red-500/30 bg-red-500/8 px-3 py-2 text-[11.5px] text-red-700 dark:text-red-300">
              {errorMsg}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  )
}
