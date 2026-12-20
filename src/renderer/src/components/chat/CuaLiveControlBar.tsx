import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Loader2,
  Monitor,
  OctagonX,
  Power,
  Sparkles,
  Wrench,
  X
} from 'lucide-react'
import type { ManagedCuaDriverStatus } from '@shared/managed-cua-driver'
import { cuaActivityStore, useCuaSessionState } from '../../lib/cua-activity-store'

type Props = {
  threadId?: string
  selectedModel?: string
  cuaDriverStatus?: ManagedCuaDriverStatus
  onDriverStatusChanged?: (status: ManagedCuaDriverStatus) => void
  onSwitchToVisionModel?: () => void
  onOpenSetupWizard?: () => void
}

function isLikelyVisionModel(model: string | undefined): boolean {
  const normalized = model?.trim().toLowerCase() ?? ''
  if (!normalized || normalized === 'auto') return true
  const shortName = normalized.includes('/') ? normalized.slice(normalized.lastIndexOf('/') + 1) : normalized
  return (
    shortName === 'deepseek-flash' ||
    shortName === 'deepseek-flash-1214' ||
    shortName === 'deepseek-v4-flash-vision-exp' ||
    /^(?:gpt-4o|gpt-4\.1|gpt-5|o1|o3|o4|claude-(?:3|4|sonnet|opus|haiku)|gemini-(?:1\.5|2|3))/.test(shortName) ||
    /(?:vision|vl|omni|4v)/i.test(shortName)
  )
}

function clampPercent(value: number): number {
  return Math.max(4, Math.min(96, value))
}

export function CuaLiveControlBar({
  threadId,
  selectedModel,
  cuaDriverStatus,
  onDriverStatusChanged,
  onSwitchToVisionModel,
  onOpenSetupWizard
}: Props): ReactElement | null {
  const { t, i18n } = useTranslation('common')
  const zh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('zh')
  const session = useCuaSessionState(threadId)
  const activity = session?.current ?? null
  const isCompleted = Boolean(session?.completed && activity)
  const [stopping, setStopping] = useState(false)
  const [enabling, setEnabling] = useState(false)
  const [previewExpanded, setPreviewExpanded] = useState(true)
  const [completedPreviewExpanded, setCompletedPreviewExpanded] = useState(false)
  const [previewSrc, setPreviewSrc] = useState<string | null>(null)
  const [appIcon, setAppIcon] = useState<string | null>(null)
  const [interruptNotice, setInterruptNotice] = useState<string | null>(null)
  const [waypointIndex, setWaypointIndex] = useState(0)
  const lastEscAtRef = useRef<number>(0)

  // Listen for main-process hotkey / physical mouse override interrupts.
  useEffect(() => {
    const off = window.workwise?.onCuaDriverInterrupted?.((event) => {
      if (event.threadId) cuaActivityStore.clearThread(event.threadId)
      else cuaActivityStore.clearAll()
      setInterruptNotice(
        event.reason === 'mouse_override'
          ? (zh ? '检测到您移动了物理鼠标，已立即暂停 AI 桌面操控并将控制权交还给您。' : 'Physical mouse movement detected — AI control paused immediately.')
          : event.reason === 'hud_stop' || event.reason === 'hud_dismiss'
            ? (zh ? '已通过桌面顶部悬浮条停止 AI 桌面操控。' : 'AI desktop control stopped from the floating HUD bar.')
            : (zh ? '已通过急停快捷键停止 AI 桌面操控。' : 'AI desktop control stopped via emergency shortcut.')
      )
    })
    return () => { off?.() }
  }, [zh])

  useEffect(() => {
    if (!interruptNotice) return
    const timer = window.setTimeout(() => setInterruptNotice(null), 5000)
    return () => window.clearTimeout(timer)
  }, [interruptNotice])

  // Reset collapsed state when a fresh completed session arrives.
  useEffect(() => {
    if (isCompleted) setCompletedPreviewExpanded(false)
  }, [isCompleted, activity?.turnId])

  // Double-Escape (Esc × 2 within 500ms) inside RailWise window triggers emergency stop.
  const activeThreadForStop =
    !isCompleted && activity && (activity.phase === 'acting' || activity.phase === 'observing')
      ? activity.threadId
      : null
  useEffect(() => {
    if (!activeThreadForStop) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      const now = Date.now()
      if (now - lastEscAtRef.current <= 500) {
        lastEscAtRef.current = 0
        void window.workwise?.emergencyStopCuaDriver?.(activeThreadForStop)
        cuaActivityStore.clearThread(activeThreadForStop)
        setInterruptNotice(zh ? '已通过连按两次 Esc 急停电脑操控。' : 'Stopped via double-Escape.')
      } else {
        lastEscAtRef.current = now
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activeThreadForStop, zh])

  // Animate virtual pointer across multi-step waypoints right inside the Live Mirror preview.
  const waypointsKey = useMemo(
    () => (activity?.actionWaypoints ?? []).map((p) => `${p.x},${p.y},${p.label ?? ''}`).join('|'),
    [activity?.actionWaypoints]
  )
  useEffect(() => {
    setWaypointIndex(0)
    const count = activity?.actionWaypoints?.length ?? 0
    if (isCompleted || count <= 1) return
    let idx = 0
    const timer = window.setInterval(() => {
      idx += 1
      if (idx >= count) {
        window.clearInterval(timer)
        return
      }
      setWaypointIndex(idx)
    }, 260)
    return () => window.clearInterval(timer)
  }, [waypointsKey, isCompleted, activity?.updatedAt, activity?.actionWaypoints?.length])

  const effectivePreviewPath = activity?.previewImagePath ?? session?.lastPreviewImagePath
  useEffect(() => {
    if (!effectivePreviewPath || !window.workwise?.readCuaDriverPreviewImage) {
      setPreviewSrc(null)
      return
    }
    let active = true
    void window.workwise.readCuaDriverPreviewImage(effectivePreviewPath)
      .then((src) => { if (active) setPreviewSrc(src) })
      .catch(() => { if (active) setPreviewSrc(null) })
    return () => { active = false }
  }, [effectivePreviewPath])

  useEffect(() => {
    const execPath = activity?.executablePath
    if (!execPath || !window.workwise?.resolveCuaDriverAppIcons) {
      setAppIcon(null)
      return
    }
    let active = true
    void window.workwise.resolveCuaDriverAppIcons([execPath])
      .then((icons) => { if (active) setAppIcon(icons[execPath] ?? null) })
      .catch(() => { if (active) setAppIcon(null) })
    return () => { active = false }
  }, [activity?.executablePath])

  if (!activity || activity.phase === 'idle') {
    if (!interruptNotice) return null
    return (
      <div
        role="status"
        aria-live="polite"
        data-testid="cua-interrupt-notice"
        className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-800 dark:text-amber-200"
      >
        <span>{interruptNotice}</span>
        <button
          type="button"
          aria-label={t('close')}
          onClick={() => setInterruptNotice(null)}
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md hover:bg-amber-500/15"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    )
  }

  if (activity.phase === 'setup_needed') {
    const canInstantEnable = Boolean(
      cuaDriverStatus?.permissions.ready &&
      cuaDriverStatus?.executablePath &&
      !cuaDriverStatus.enabled
    )
    const handleInstantEnable = async (): Promise<void> => {
      if (enabling || !window.workwise?.completeCuaDriverSetup) return
      setEnabling(true)
      try {
        const res = await window.workwise.completeCuaDriverSetup()
        if (res?.status) onDriverStatusChanged?.(res.status)
        if (res?.ok && res.status.state === 'ready') {
          cuaActivityStore.clearThread(activity.threadId)
        }
      } finally {
        setEnabling(false)
      }
    }

    return (
      <div
        role="status"
        aria-live="polite"
        data-testid="cua-setup-needed-bar"
        className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-accent/40 bg-ds-card px-3 py-2.5 text-[12px] shadow-sm"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-400">
            <AlertTriangle className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0">
            <p className="truncate font-semibold text-ds-ink">
              {canInstantEnable
                ? (zh ? '电脑操控已准备就绪，当前处于关闭状态' : 'Computer Use is ready to turn on')
                : (zh ? '需要授予 macOS 系统权限以启用电脑操控' : 'System permissions needed for Computer Use')}
            </p>
            {activity.actionSummary ? (
              <p className="truncate text-[11px] text-ds-muted">{activity.actionSummary}</p>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {canInstantEnable ? (
            <button
              type="button"
              disabled={enabling}
              data-testid="cua-instant-enable-btn"
              onClick={() => void handleInstantEnable()}
              className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-accent px-2.5 text-[11.5px] font-semibold text-white transition hover:brightness-105 disabled:opacity-50"
            >
              {enabling ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Power className="h-3.5 w-3.5" />}
              <span>{enabling ? (zh ? '正在开启…' : 'Enabling…') : (zh ? '立即开启电脑操控' : 'Enable Computer Use')}</span>
            </button>
          ) : onOpenSetupWizard ? (
            <button
              type="button"
              data-testid="cua-open-setup-wizard-btn"
              onClick={onOpenSetupWizard}
              className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-accent px-2.5 text-[11.5px] font-semibold text-white transition hover:brightness-105"
            >
              <Wrench className="h-3.5 w-3.5" />
              <span>{zh ? '去授权' : 'Grant Permissions'}</span>
            </button>
          ) : null}
          <button
            type="button"
            aria-label={t('close')}
            onClick={() => cuaActivityStore.clearThread(activity.threadId)}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-ds-border text-ds-muted hover:bg-ds-hover hover:text-ds-ink"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    )
  }

  const canFocusTarget = Boolean(
    window.workwise?.focusCuaTargetApp && (activity.appId || activity.executablePath)
  )
  const handleFocusTarget = (): void => {
    void window.workwise?.focusCuaTargetApp?.({
      ...(activity.appId ? { appId: activity.appId } : {}),
      ...(activity.executablePath ? { executablePath: activity.executablePath } : {})
    })
  }

  // Completed session compact summary card (dismissible, lets user inspect final screenshot or jump to app).
  if (isCompleted) {
    const stepCount = session?.steps.length ?? 0
    return (
      <div
        role="status"
        aria-live="polite"
        data-testid="cua-completed-bar"
        className="mb-2 rounded-xl border border-emerald-500/30 bg-ds-card px-3 py-2 text-[12px] shadow-xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
            {appIcon ? <img src={appIcon} alt="" className="h-4 w-4 shrink-0 rounded" /> : null}
            <span className="truncate font-medium text-ds-ink">
              {zh
                ? `已完成桌面操作 · ${activity.appName || '桌面应用'}${stepCount > 0 ? `（${stepCount} 步）` : ''}`
                : `Computer Use finished · ${activity.appName || 'Desktop App'}${stepCount > 0 ? ` (${stepCount} steps)` : ''}`}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {canFocusTarget ? (
              <button
                type="button"
                data-testid="cua-focus-target-btn"
                onClick={handleFocusTarget}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-ds-border bg-ds-subtle px-2 text-[11px] font-medium text-ds-ink transition hover:bg-ds-hover"
              >
                <ExternalLink className="h-3 w-3" />
                <span>{zh ? '切到窗口' : 'Show App'}</span>
              </button>
            ) : null}
            {previewSrc ? (
              <button
                type="button"
                onClick={() => setCompletedPreviewExpanded((prev) => !prev)}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-ds-border bg-ds-subtle px-2 text-[11px] font-medium text-ds-ink transition hover:bg-ds-hover"
              >
                <span>{zh ? '最终画面' : 'Snapshot'}</span>
                {completedPreviewExpanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
              </button>
            ) : null}
            <button
              type="button"
              aria-label={t('close')}
              onClick={() => cuaActivityStore.clearThread(activity.threadId)}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-ds-muted hover:bg-ds-hover hover:text-ds-ink"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {previewSrc && completedPreviewExpanded ? (
          <div className="mt-2 flex justify-center overflow-hidden rounded-lg border border-ds-border bg-ds-main p-2">
            <img
              src={previewSrc}
              alt={activity.windowTitle || activity.appName || 'CUA final snapshot'}
              className="max-h-52 w-auto max-w-full rounded object-contain shadow-xs"
            />
          </div>
        ) : null}
      </div>
    )
  }

  const needsVisionHint = Boolean(selectedModel && !isLikelyVisionModel(selectedModel) && onSwitchToVisionModel)
  const effectiveBounds = activity.windowBounds ?? session?.lastWindowBounds
  const activeWaypoint =
    activity.actionWaypoints && activity.actionWaypoints.length > 0
      ? activity.actionWaypoints[Math.min(waypointIndex, activity.actionWaypoints.length - 1)]
      : activity.actionPoint
        ? { x: activity.actionPoint.x, y: activity.actionPoint.y }
        : undefined
  const previewWaypointsPct =
    activity.actionWaypoints && activity.actionWaypoints.length > 1 && effectiveBounds && effectiveBounds.width > 0 && effectiveBounds.height > 0
      ? activity.actionWaypoints.map((pt) => ({
          left: clampPercent((pt.x / effectiveBounds.width) * 100),
          top: clampPercent((pt.y / effectiveBounds.height) * 100)
        }))
      : null
  const previewPointerPct =
    activeWaypoint && effectiveBounds && effectiveBounds.width > 0 && effectiveBounds.height > 0
      ? {
          left: clampPercent((activeWaypoint.x / effectiveBounds.width) * 100),
          top: clampPercent((activeWaypoint.y / effectiveBounds.height) * 100),
          label: 'label' in activeWaypoint ? activeWaypoint.label : undefined
        }
      : null

  const handleEmergencyStop = async (): Promise<void> => {
    if (stopping) return
    setStopping(true)
    try {
      await window.workwise?.emergencyStopCuaDriver?.(activity.threadId)
      cuaActivityStore.clearThread(activity.threadId)
    } finally {
      setStopping(false)
    }
  }

  const recentSteps = (session?.steps ?? []).slice(-4)

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="cua-live-control-bar"
      className="mb-2 overflow-hidden rounded-xl border border-accent/35 bg-ds-card shadow-sm"
    >
      {/* Top control header */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[12px]">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="relative flex h-2 w-2 shrink-0">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-accent opacity-70" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-accent" />
          </span>
          {appIcon ? (
            <img src={appIcon} alt="" className="h-5 w-5 shrink-0 rounded" />
          ) : (
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-accent/15 text-accent">
              <Monitor className="h-3.5 w-3.5" />
            </span>
          )}
          <span className="truncate font-semibold text-ds-ink">
            {activity.appName || t('connectorHubCuaDriver')}
          </span>
          {activity.windowTitle && activity.windowTitle !== activity.appName ? (
            <span className="hidden min-w-0 truncate text-ds-muted sm:inline">· {activity.windowTitle}</span>
          ) : null}
          <span className="shrink-0 rounded-md bg-ds-subtle px-1.5 py-0.5 text-[11px] font-medium text-ds-muted">
            {activity.deliveryMode === 'foreground' ? t('cuaLiveModeForeground') : t('cuaLiveModeBackground')}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {canFocusTarget ? (
            <button
              type="button"
              data-testid="cua-focus-target-btn"
              onClick={handleFocusTarget}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-ds-border bg-ds-subtle px-2 text-[11px] font-medium text-ds-ink transition hover:bg-ds-hover"
            >
              <ExternalLink className="h-3 w-3" />
              <span>{zh ? '切到窗口' : 'Show App'}</span>
            </button>
          ) : null}
          {previewSrc ? (
            <button
              type="button"
              onClick={() => setPreviewExpanded((prev) => !prev)}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-ds-border bg-ds-subtle px-2 text-[11px] font-medium text-ds-ink transition hover:bg-ds-hover"
            >
              <span>{t('cuaLivePreviewToggle')}</span>
              {previewExpanded ? <ChevronDown className="h-3 w-3" /> : <ChevronUp className="h-3 w-3" />}
            </button>
          ) : null}
          <button
            type="button"
            disabled={stopping}
            data-testid="cua-emergency-stop-button"
            onClick={() => void handleEmergencyStop()}
            title={zh ? '点击立即停止，或按急停快捷键（macOS: Cmd+Shift+Esc；Windows: Ctrl+Shift+Backspace）或应用内连按两次 Esc' : 'Click to stop immediately, or use emergency shortcut (macOS: Cmd+Shift+Esc; Windows: Ctrl+Shift+Backspace) or Esc×2'}
            className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-red-600 px-2.5 text-[11px] font-semibold text-white transition hover:bg-red-700 disabled:opacity-50"
          >
            <OctagonX className="h-3.5 w-3.5" />
            <span>{stopping ? t('cuaLiveStopping') : t('cuaLiveEmergencyStop')}</span>
          </button>
        </div>
      </div>

      {/* Live human-readable action & step trail */}
      {activity.actionSummary || recentSteps.length > 0 ? (
        <div className="border-t border-ds-border-muted bg-ds-subtle/60 px-3 py-1.5 text-[11.5px]">
          {activity.actionSummary ? (
            <p className="truncate font-medium text-ds-ink">{activity.actionSummary}</p>
          ) : null}
          {recentSteps.length > 1 ? (
            <div className="mt-1 flex flex-wrap items-center gap-1 text-[10.5px] text-ds-muted">
              {recentSteps.map((step, index) => {
                const isLatest = index === recentSteps.length - 1
                return (
                  <span
                    key={step.id}
                    className={`inline-flex max-w-[200px] items-center gap-1 truncate rounded px-1.5 py-0.5 ${
                      isLatest ? 'bg-accent/12 font-medium text-accent' : 'bg-ds-card text-ds-muted'
                    }`}
                  >
                    <span className="truncate">{isLatest ? '●' : '✓'} {step.summary}</span>
                  </span>
                )
              })}
            </div>
          ) : null}
        </div>
      ) : null}

      {needsVisionHint ? (
        <div className="mx-3 mt-2 flex items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-200">
          <span>{t('cuaLiveVisionModelHint')}</span>
          <button
            type="button"
            onClick={onSwitchToVisionModel}
            className="inline-flex shrink-0 items-center gap-1 rounded-md bg-accent px-2 py-0.5 font-medium text-white hover:brightness-105"
          >
            <Sparkles className="h-3 w-3" />
            <span>{t('cuaLiveSwitchFlash')}</span>
          </button>
        </div>
      ) : null}

      {/* Live Annotated Mirror Viewport with animated virtual cursor */}
      {previewSrc && previewExpanded ? (
        <div className="m-2.5 flex justify-center overflow-hidden rounded-lg border border-ds-border bg-ds-main p-2">
          <div className="relative inline-block max-w-full">
            <img
              src={previewSrc}
              alt={activity.windowTitle || activity.appName || 'CUA window preview'}
              className="block max-h-52 w-auto max-w-full rounded object-contain shadow-xs"
            />
            {previewWaypointsPct ? (
              <svg
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
                className="pointer-events-none absolute inset-0 h-full w-full"
              >
                <polyline
                  points={previewWaypointsPct.map((p) => `${p.left},${p.top}`).join(' ')}
                  fill="none"
                  stroke="rgba(37, 99, 235, 0.78)"
                  strokeWidth="1.2"
                  strokeDasharray="3 2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            ) : null}
            {previewPointerPct ? (
              <div
                data-testid="cua-preview-virtual-cursor"
                style={{
                  left: `${previewPointerPct.left}%`,
                  top: `${previewPointerPct.top}%`,
                  transition: 'left 220ms cubic-bezier(0.22, 1, 0.36, 1), top 220ms cubic-bezier(0.22, 1, 0.36, 1)'
                }}
                className="pointer-events-none absolute z-10"
              >
                <span className="absolute -left-3 -top-3 h-6 w-6 animate-ping rounded-full bg-blue-500/35" />
                <span className="absolute -left-2 -top-2 h-4 w-4 rounded-full border-2 border-blue-500 bg-blue-500/20" />
                <svg
                  className="relative -left-0.5 -top-0.5 h-5 w-5 drop-shadow"
                  viewBox="0 0 24 24"
                  fill="none"
                >
                  <path
                    d="M4 2.5L19.5 12.2L12.6 13.7L9.3 20.5L4 2.5Z"
                    fill="#2563EB"
                    stroke="#FFFFFF"
                    strokeWidth="2"
                    strokeLinejoin="round"
                  />
                </svg>
                {previewPointerPct.label ? (
                  <span className="absolute left-4 top-3.5 whitespace-nowrap rounded-full bg-blue-600 px-1.5 py-0.5 text-[10px] font-semibold text-white shadow">
                    {previewPointerPct.label}
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  )
}
