import { useEffect, useId, useRef, useState, type ReactElement } from 'react'
import { Check, ChevronDown, Eye, ShieldCheck, Sparkles } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ApprovalPolicy, SandboxMode } from '@shared/app-settings'
import {
  PERMISSION_PRESETS,
  inferPermissionPreset,
  permissionPresetSpec,
  type PermissionPresetId
} from '@shared/permission-presets'
import { AnchoredMenu } from '../ui/AnchoredMenu'

export type ComposerExecutionSettings = {
  approvalPolicy: ApprovalPolicy
  sandboxMode: SandboxMode
}

type Props = {
  compact?: boolean
  value: ComposerExecutionSettings
  applying?: boolean
  disabled?: boolean
  onChange: (patch: Partial<ComposerExecutionSettings>) => void
}

function presetKeys(id: PermissionPresetId): { labelKey: string; descKey: string } {
  if (id === 'full-access') {
    return { labelKey: 'permissionPresetFullAccess', descKey: 'permissionPresetFullAccessDesc' }
  }
  if (id === 'read-only') {
    return { labelKey: 'permissionPresetReadOnly', descKey: 'permissionPresetReadOnlyDesc' }
  }
  return { labelKey: 'permissionPresetDefault', descKey: 'permissionPresetDefaultDesc' }
}

export function FloatingComposerExecutionPicker({
  compact = false,
  value,
  applying = false,
  disabled = false,
  onChange
}: Props): ReactElement {
  const { t } = useTranslation(['common', 'settings'])
  const [open, setOpen] = useState(false)
  useEffect(() => { if (disabled || applying) setOpen(false) }, [disabled, applying])
  const anchorRef = useRef<HTMLButtonElement>(null)
  const id = useId()
  const activePreset = inferPermissionPreset(value.approvalPolicy, value.sandboxMode)
  const Icon = activePreset === 'full-access' ? Sparkles : activePreset === 'read-only' ? Eye : ShieldCheck
  const currentLabel = t(`settings:${presetKeys(activePreset).labelKey}`)

  const selectPreset = (presetId: PermissionPresetId): void => {
    const spec = permissionPresetSpec(presetId)
    onChange({
      approvalPolicy: spec.approvalPolicy,
      sandboxMode: spec.sandboxMode
    })
    if (typeof window !== 'undefined') {
      const allowAll = presetId === 'full-access'
      try {
        window.localStorage.setItem('railwise:session-auto-approve-pref', allowAll ? 'on' : 'off')
      } catch { /* ignore */ }
      window.dispatchEvent(new CustomEvent('railwise:global-auto-approve-changed', {
        detail: { allowAll }
      }))
    }
    setOpen(false)
    anchorRef.current?.focus({ preventScroll: true })
  }

  return (
    <div className="ds-no-drag min-w-0 shrink">
      <button
        ref={anchorRef}
        type="button"
        disabled={disabled || applying}
        onClick={() => setOpen((current) => !current)}
        className={`inline-flex ${compact ? 'h-7 px-2 text-[11.5px]' : 'h-8 px-2.5 text-[12px]'} max-w-full shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border-muted bg-ds-card font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-55`}
        title={currentLabel}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-controls={open ? id : undefined}
        aria-label={t('common:composerExecutionLabel')}
        onKeyDown={event => { if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setOpen(true) } }}
      >
        <Icon className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
        <span className="max-w-[120px] truncate">
          {applying ? t('common:composerExecutionApplying') : currentLabel}
        </span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
      </button>

      <AnchoredMenu id={id} open={open && !disabled && !applying} onOpenChange={setOpen} anchorRef={anchorRef}
        label={t('common:composerExecutionLabel')} width={280}>
          {PERMISSION_PRESETS.map((preset) => {
            const keys = presetKeys(preset.id)
            const selected = activePreset === preset.id
            return (
              <button
                key={preset.id}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                onClick={() => selectPreset(preset.id)}
                className={`flex w-full items-start justify-between gap-2.5 rounded-lg px-2.5 py-2 text-left transition ${
                  selected ? 'bg-ds-hover text-ds-ink' : 'text-ds-muted hover:bg-ds-hover/70 hover:text-ds-ink'
                }`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-[12.5px] font-semibold text-ds-ink">{t(`settings:${keys.labelKey}`)}</span>
                  <span className="mt-0.5 block text-[11.5px] leading-4 text-ds-faint">{t(`settings:${keys.descKey}`)}</span>
                </span>
                {selected ? <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" strokeWidth={2.2} /> : null}
              </button>
            )
          })}
      </AnchoredMenu>
    </div>
  )
}
