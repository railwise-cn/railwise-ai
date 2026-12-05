import type { ReactElement } from 'react'
import { useEffect, useState } from 'react'
import { FolderOpen, X } from 'lucide-react'
import {
  mergeScheduleSettings,
  normalizeScheduleModelForProvider,
  scheduleModelOptionsForProvider,
  type ScheduleSettingsV1
} from '@shared/app-settings'
import { formatWorkspacePickerError } from '../../lib/format-workspace-picker-error'

function splitLooseList(value: string): string[] {
  return value
    .split(/[\n,]/u)
    .map((item) => item.trim())
    .filter(Boolean)
}

export function ScheduleDefaultsDialog({
  schedule,
  providerId,
  onClose,
  onSave,
  t
}: {
  schedule: ScheduleSettingsV1
  providerId?: string
  onClose: () => void
  onSave: (patch: Parameters<typeof mergeScheduleSettings>[1]) => Promise<void>
  t: (key: string, values?: Record<string, unknown>) => string
}): ReactElement {
  const [draft, setDraft] = useState({
    enabled: schedule.enabled,
    defaultWorkspaceRoot: schedule.defaultWorkspaceRoot,
    model: schedule.model,
    promptPrefix: schedule.promptPrefix,
    defaultNames: schedule.skills.defaultNames.join(', '),
    extraDirs: schedule.skills.extraDirs.join('\n')
  })
  const [saving, setSaving] = useState(false)
  const [dialogError, setDialogError] = useState<string | null>(null)
  const selectedModel = normalizeScheduleModelForProvider(draft.model, providerId)
  const modelOptions = scheduleModelOptionsForProvider(selectedModel, providerId)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !saving) onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose, saving])

  const update = (patch: Partial<typeof draft>): void => {
    setDraft((current) => ({ ...current, ...patch }))
  }

  const pickDefaultWorkspace = async (): Promise<void> => {
    try {
      if (typeof window.workwise?.pickWorkspaceDirectory !== 'function') {
        throw new Error(t('workspacePickerUnavailable'))
      }
      const picked = await window.workwise.pickWorkspaceDirectory(draft.defaultWorkspaceRoot.trim() || undefined)
      if (picked.canceled || !picked.path) return
      update({ defaultWorkspaceRoot: picked.path })
      setDialogError(null)
    } catch (error) {
      setDialogError(formatWorkspacePickerError(error))
    }
  }

  const save = async (): Promise<void> => {
    if (saving) return
    setSaving(true)
    setDialogError(null)
    try {
      await onSave({
        enabled: draft.enabled,
        defaultWorkspaceRoot: draft.defaultWorkspaceRoot,
        model: draft.model,
        mode: 'agent',
        promptPrefix: draft.promptPrefix,
        skills: {
          defaultNames: splitLooseList(draft.defaultNames),
          extraDirs: splitLooseList(draft.extraDirs)
        }
      })
    } catch (error) {
      setDialogError(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="ds-no-drag fixed inset-0 z-[95] flex items-center justify-center bg-black/40 px-4 backdrop-blur-sm"
      onMouseDown={() => { if (!saving) onClose() }}
    >
      <div
        role="dialog"
        aria-modal="true"
        onMouseDown={(event) => event.stopPropagation()}
        className="max-h-[calc(100vh-4rem)] w-full max-w-[620px] overflow-y-auto rounded-2xl border border-ds-border bg-ds-card p-6 shadow-[0_28px_90px_rgba(0,0,0,0.28)]"
      >
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-[15px] font-semibold text-ds-ink">
            {t('scheduleDefaultsTitle')}
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink disabled:opacity-45"
            aria-label={t('close')}
            title={t('close')}
          >
            <X className="h-4 w-4" strokeWidth={1.7} />
          </button>
        </div>

        <div className="mt-5 flex items-center justify-between gap-3 rounded-xl bg-ds-subtle px-3 py-2">
          <span className="text-[13px] text-ds-muted">{t('scheduleGlobalEnabled')}</span>
          <label className="inline-flex items-center">
            <input
              type="checkbox"
              checked={draft.enabled}
              onChange={(event) => update({ enabled: event.target.checked })}
              className="sr-only"
            />
            <span className={`relative h-5 w-9 rounded-full transition ${draft.enabled ? 'bg-accent' : 'bg-ds-border'}`}>
              <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition ${draft.enabled ? 'left-[18px]' : 'left-0.5'}`} />
            </span>
          </label>
        </div>

        <div className="mt-4 grid gap-4">
          <label className="flex flex-col gap-2 text-[13px] font-medium text-ds-ink">
            {t('scheduleModel')}
            <select
              value={selectedModel}
              onChange={(event) => update({ model: event.target.value })}
              className="w-full rounded-xl border border-ds-border bg-ds-main/60 px-3 py-2 text-[14px] text-ds-ink outline-none focus:border-accent/40 focus:ring-1 focus:ring-accent/25"
            >
              {modelOptions.map((model) => (
                <option key={model} value={model}>{model}</option>
              ))}
            </select>
          </label>
        </div>

        <div className="mt-4 flex flex-col gap-2 text-[13px] font-medium text-ds-ink">
          <label htmlFor="schedule-defaults-workspace">{t('scheduleDefaultWorkspace')}</label>
          <div className="flex gap-2">
            <input
              id="schedule-defaults-workspace"
              value={draft.defaultWorkspaceRoot}
              onChange={(event) => update({ defaultWorkspaceRoot: event.target.value })}
              placeholder={t('scheduleWorkspacePlaceholder')}
              className="min-w-0 flex-1 rounded-xl border border-ds-border bg-ds-main/60 px-3 py-2 text-[14px] text-ds-ink outline-none focus:border-accent/40 focus:ring-1 focus:ring-accent/25"
            />
            <button
              type="button"
              onClick={() => void pickDefaultWorkspace()}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-ds-border bg-ds-card px-3 py-2 text-[13px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
            >
              <FolderOpen className="h-4 w-4" strokeWidth={1.75} />
              {draft.defaultWorkspaceRoot.trim() ? t('changeWorkspace') : t('selectWorkspace')}
            </button>
          </div>
        </div>

        <label className="mt-4 flex flex-col gap-2 text-[13px] font-medium text-ds-ink">
          {t('schedulePromptPrefix')}
          <textarea
            value={draft.promptPrefix}
            onChange={(event) => update({ promptPrefix: event.target.value })}
            placeholder={t('schedulePromptPrefixPlaceholder')}
            className="min-h-[110px] w-full resize-y rounded-xl border border-ds-border bg-ds-main/60 px-3 py-3 text-[14px] leading-6 text-ds-ink outline-none focus:border-accent/40 focus:ring-1 focus:ring-accent/25"
          />
        </label>

        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <label className="flex flex-col gap-2 text-[13px] font-medium text-ds-ink">
            {t('scheduleDefaultSkills')}
            <textarea
              value={draft.defaultNames}
              onChange={(event) => update({ defaultNames: event.target.value })}
              placeholder={t('scheduleDefaultSkillsPlaceholder')}
              className="min-h-[92px] w-full resize-y rounded-xl border border-ds-border bg-ds-main/60 px-3 py-3 text-[14px] leading-6 text-ds-ink outline-none focus:border-accent/40 focus:ring-1 focus:ring-accent/25"
            />
          </label>
          <label className="flex flex-col gap-2 text-[13px] font-medium text-ds-ink">
            {t('scheduleExtraSkillDirs')}
            <textarea
              value={draft.extraDirs}
              onChange={(event) => update({ extraDirs: event.target.value })}
              placeholder={t('scheduleExtraSkillDirsPlaceholder')}
              className="min-h-[92px] w-full resize-y rounded-xl border border-ds-border bg-ds-main/60 px-3 py-3 text-[14px] leading-6 text-ds-ink outline-none focus:border-accent/40 focus:ring-1 focus:ring-accent/25"
            />
          </label>
        </div>

        {dialogError ? (
          <div role="alert" className="mt-4 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200">
            {dialogError}
          </div>
        ) : null}

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="h-9 rounded-lg border border-ds-border bg-ds-card px-4 text-[13px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink disabled:opacity-45"
          >
            {t('cancel')}
          </button>
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving}
            className="h-9 rounded-lg bg-accent px-4 text-[13px] font-semibold text-white transition hover:brightness-105 disabled:opacity-45"
          >
            {t('confirm')}
          </button>
        </div>
      </div>
    </div>
  )
}
