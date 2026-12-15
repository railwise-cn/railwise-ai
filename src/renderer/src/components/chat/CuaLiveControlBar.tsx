import { useEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, ChevronDown, ChevronUp, Monitor, OctagonX, Sparkles, Wrench, X } from 'lucide-react'
import { cuaActivityStore, useCuaActivity } from '../../lib/cua-activity-store'

type Props = {
  threadId?: string
  selectedModel?: string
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

export function CuaLiveControlBar({ threadId, selectedModel, onSwitchToVisionModel, onOpenSetupWizard }: Props): ReactElement | null {
  const { t, i18n } = useTranslation('common')
  const zh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('zh')
  const activity = useCuaActivity(threadId)
  const [stopping, setStopping] = useState(false)
  const [previewExpanded, setPreviewExpanded] = useState(true)
  const [previewSrc, setPreviewSrc] = useState<string | null>(null)
  const [appIcon, setAppIcon] = useState<string | null>(null)
  const [interruptNotice, setInterruptNotice] = useState<string | null>(null)
  const lastEscAtRef = useRef<number>(0)

  // Listen for main-process hotkey / physical mouse override interrupts.
  useEffect(() => {
    const off = window.workwise?.onCuaDriverInterrupted?.((event) => {
      if (event.threadId) cuaActivityStore.clearThread(event.threadId)
      else cuaActivityStore.clearAll()
      setInterruptNotice(
        event.reason === 'mouse_override'
          ? (zh ? '检测到您移动了物理鼠标，已立即暂停 AI 桌面操控并将控制权交还给您。' : 'Physical mouse movement detected — AI control paused immediately.')
          : (zh ? '已通过全局急停快捷键停止 AI 桌面操控。' : 'AI desktop control stopped via emergency shortcut.')
      )
    })
    return () => { off?.() }
  }, [zh])

  useEffect(() => {
    if (!interruptNotice) return
    const timer = window.setTimeout(() => setInterruptNotice(null), 5000)
    return () => window.clearTimeout(timer)
  }, [interruptNotice])

  // Double-Escape (Esc × 2 within 500ms) inside RailWise window triggers emergency stop (Skydive-style).
  const activeThreadForStop = activity && (activity.phase === 'acting' || activity.phase === 'observing') ? activity.threadId : null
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

  useEffect(() => {
    const path = activity?.previewImagePath
    if (!path || !window.workwise?.readCuaDriverPreviewImage) {
      setPreviewSrc(null)
      return
    }
    let active = true
    void window.workwise.readCuaDriverPreviewImage(path)
      .then((src) => { if (active) setPreviewSrc(src) })
      .catch(() => { if (active) setPreviewSrc(null) })
    return () => { active = false }
  }, [activity?.previewImagePath])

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
              {zh ? '电脑操控（CUA Driver）尚未完成配置或缺少系统权限' : 'Computer Use (CUA Driver) needs setup or permissions'}
            </p>
            {activity.actionSummary ? (
              <p className="truncate text-[11px] text-ds-muted">{activity.actionSummary}</p>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {onOpenSetupWizard ? (
            <button
              type="button"
              data-testid="cua-open-setup-wizard-btn"
              onClick={onOpenSetupWizard}
              className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-accent px-2.5 text-[11.5px] font-semibold text-white transition hover:brightness-105"
            >
              <Wrench className="h-3.5 w-3.5" />
              <span>{zh ? '立即配置（拖入权限向导）' : 'Open Setup Wizard'}</span>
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

  const needsVisionHint = Boolean(selectedModel && !isLikelyVisionModel(selectedModel) && onSwitchToVisionModel)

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

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="cua-live-control-bar"
      className="mb-2 rounded-xl border border-accent/35 bg-ds-card px-3 py-2 text-[12px] shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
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
          {activity.windowTitle ? (
            <span className="hidden min-w-0 truncate text-ds-muted sm:inline">· {activity.windowTitle}</span>
          ) : null}
          <span className="shrink-0 rounded-md bg-ds-subtle px-1.5 py-0.5 text-[11px] text-ds-muted">
            {activity.deliveryMode === 'foreground' ? t('cuaLiveModeForeground') : t('cuaLiveModeBackground')}
          </span>
          {activity.actionSummary ? (
            <span className="hidden truncate font-mono text-[11px] text-ds-faint md:inline">{activity.actionSummary}</span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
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
            title={zh ? '快捷键：Cmd+Shift+Esc 或连按两次 Esc；前台操作时移动物理鼠标亦可接管' : 'Shortcut: Cmd+Shift+Esc or press Esc twice; move mouse to take over'}
            className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-red-600 px-2.5 text-[11px] font-semibold text-white transition hover:bg-red-700 disabled:opacity-50"
          >
            <OctagonX className="h-3.5 w-3.5" />
            <span>{stopping ? t('cuaLiveStopping') : t('cuaLiveEmergencyStop')}</span>
          </button>
        </div>
      </div>

      {needsVisionHint ? (
        <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-200">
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

      {previewSrc && previewExpanded ? (
        <div className="mt-2 overflow-hidden rounded-lg border border-ds-border bg-ds-main">
          <img
            src={previewSrc}
            alt={activity.windowTitle || activity.appName || 'CUA window preview'}
            className="max-h-44 w-full object-contain"
          />
        </div>
      ) : null}
    </div>
  )
}
