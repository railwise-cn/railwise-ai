import { useEffect, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronUp, Monitor, OctagonX, Sparkles } from 'lucide-react'
import { cuaActivityStore, useCuaActivity } from '../../lib/cua-activity-store'

type Props = {
  threadId?: string
  selectedModel?: string
  onSwitchToVisionModel?: () => void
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

export function CuaLiveControlBar({ threadId, selectedModel, onSwitchToVisionModel }: Props): ReactElement | null {
  const { t } = useTranslation('common')
  const activity = useCuaActivity(threadId)
  const [stopping, setStopping] = useState(false)
  const [previewExpanded, setPreviewExpanded] = useState(true)
  const [previewSrc, setPreviewSrc] = useState<string | null>(null)
  const [appIcon, setAppIcon] = useState<string | null>(null)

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

  if (!activity || activity.phase === 'idle') return null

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
