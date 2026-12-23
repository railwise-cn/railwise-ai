import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactElement
} from 'react'
import { Brain, Check, ChevronDown, ChevronRight, Gauge } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ModelProviderModelGroup } from '@shared/workwise-api'
import { AnchoredMenu } from '../ui/AnchoredMenu'
import {
  isVisibleComposerModelId,
  isVisibleComposerModelIdForProvider,
  normalizeComposerModelForProvider
} from '@shared/default-composer-models'

export type ComposerReasoningEffort = 'off' | 'low' | 'medium' | 'high' | 'max'

type ComposerModelGroupInput = ModelProviderModelGroup & {
  configured?: boolean
}

type Props = {
  compact: boolean
  mode: 'select' | 'combobox'
  composerModel: string
  composerProviderId?: string
  composerPickList: string[]
  composerModelGroups?: ComposerModelGroupInput[]
  canChangeModel: boolean
  stretch?: boolean
  composerReasoningEffort?: string
  onComposerModelChange: (modelId: string, providerId?: string) => void
  onComposerReasoningEffortChange?: (effort: ComposerReasoningEffort) => void
}

const REASONING_OPTIONS: Array<{ id: ComposerReasoningEffort; labelKey: string }> = [
  { id: 'off', labelKey: 'composerReasoningOff' },
  { id: 'low', labelKey: 'composerReasoningLow' },
  { id: 'medium', labelKey: 'composerReasoningMedium' },
  { id: 'high', labelKey: 'composerReasoningHigh' },
  { id: 'max', labelKey: 'composerReasoningMax' }
]

type ComposerModelMenuGroup = {
  providerId: string
  label: string
  modelIds: string[]
  configured?: boolean
}

type ModelDisplayInfo = {
  label: string
  tags: string[]
}

const UNGROUPED_MODEL_PROVIDER_ID = '__composer_models__'

function isVisibleForProviderGroups(
  modelId: string,
  groups: readonly ModelProviderModelGroup[]
): boolean {
  return groups.some((group) => group.modelIds.includes(modelId) && isVisibleComposerModelIdForProvider(modelId, group.providerId)) ||
    isVisibleComposerModelId(modelId)
}

export function modelSupportsReasoningEffort(modelId: string | undefined): boolean {
  const raw = modelId?.trim().toLowerCase() ?? ''
  if (!raw || raw === 'auto') return true
  const shortName = raw.includes('/') ? raw.slice(raw.lastIndexOf('/') + 1) : raw
  if (/(?:thinking|reasoner|reasoning|\br1\b|-r1\b|\bqwq\b)/.test(shortName)) {
    return true
  }
  if (
    shortName === 'deepseek-chat' ||
    /^gpt-4\.1(?:-|$)/.test(shortName) ||
    /^gpt-4o(?:-|$)/.test(shortName) ||
    /^gpt-4(?:-turbo|$)/.test(shortName) ||
    /^gpt-3\.5/.test(shortName) ||
    /^qwen-(?:turbo|plus|max|long)(?:-|$)/.test(shortName) ||
    /^qwen2(?:\.\d+)?-/.test(shortName) ||
    /^glm-4-(?:flash|air|plus)(?:-|$)/.test(shortName) ||
    /^moonshot-v1-/.test(shortName) ||
    /^claude-3(?:-5)?-haiku/.test(shortName) ||
    /^claude-3-5-sonnet/.test(shortName) ||
    /^agnes-/.test(shortName)
  ) {
    return false
  }
  return true
}

export function formatComposerModelDisplayName(modelId: string): string {
  const trimmed = modelId.trim()
  if (!trimmed) return ''
  const lower = trimmed.toLowerCase()
  const shortName = lower.includes('/') ? lower.slice(lower.lastIndexOf('/') + 1) : lower
  switch (shortName) {
    case 'deepseek-flash':
      return 'DeepSeek V4.1 Flash'
    case 'deepseek-flash-1214':
      return 'DeepSeek V4.1 Flash (1214)'
    case 'deepseek-pro':
    case 'deepseek-v4-pro':
      return 'DeepSeek V4 Pro'
    case 'deepseek-v4-flash':
      return 'DeepSeek V4 Flash'
    case 'deepseek-reasoner':
      return 'DeepSeek Reasoner'
    case 'deepseek-chat':
      return 'DeepSeek Chat'
    default:
      return trimmed
  }
}

function describeComposerModel(
  modelId: string,
  t: (key: string) => string
): ModelDisplayInfo {
  const trimmed = modelId.trim()
  const lower = trimmed.toLowerCase()
  const shortName = lower.includes('/') ? lower.slice(lower.lastIndexOf('/') + 1) : lower
  const label = formatComposerModelDisplayName(trimmed)
  const tags: string[] = []
  if (
    shortName === 'deepseek-flash' ||
    shortName === 'deepseek-flash-1214' ||
    shortName === 'deepseek-pro' ||
    shortName === 'deepseek-v4-pro' ||
    shortName === 'deepseek-v4-flash'
  ) {
    tags.push('1M', t('composerModelTagCacheSavings'), t('composerModelTagReasoning'))
  } else if (shortName === 'deepseek-reasoner') {
    tags.push(t('composerModelTagCacheSavings'), t('composerModelTagReasoning'))
  } else if (shortName === 'deepseek-chat') {
    tags.push(t('composerModelTagCacheSavings'))
  } else if (/^gemini-(?:1\.5|2|3)/.test(shortName)) {
    tags.push('1M')
    if (modelSupportsReasoningEffort(trimmed)) tags.push(t('composerModelTagReasoning'))
  } else if (/^claude-(?:3-7|4|sonnet-4|opus-4)/.test(shortName)) {
    tags.push('200K', t('composerModelTagReasoning'))
  } else if (/^(?:o1|o3|o4|gpt-5|mimo-|minimax-m)/.test(shortName)) {
    tags.push(t('composerModelTagReasoning'))
  }
  return { label, tags }
}

export function FloatingComposerModelPicker({
  compact,
  mode,
  composerModel,
  composerProviderId,
  composerPickList,
  composerModelGroups = [],
  canChangeModel,
  stretch = false,
  composerReasoningEffort = 'max',
  onComposerModelChange,
  onComposerReasoningEffortChange
}: Props): ReactElement {
  const { t } = useTranslation('common')
  const pickerRef = useRef<HTMLButtonElement>(null)
  const wasMenuOpenRef = useRef(false)
  const menuId = useId()
  const [menuOpen, setMenuOpen] = useState(false)
  const [activeProviderId, setActiveProviderId] = useState<string | null>(null)
  const currentProviderId = composerProviderId
  const currentModel = normalizeComposerModelForProvider(composerModel, currentProviderId)
  const modelOptions = useMemo(() => {
    const ordered = new Set<string>()
    for (const id of composerPickList) {
      const normalized = id.trim()
      if (normalized && isVisibleForProviderGroups(normalized, composerModelGroups)) ordered.add(normalized)
    }
    if (currentModel) ordered.add(currentModel)
    return [...ordered]
  }, [composerModelGroups, composerPickList, currentModel])
  const providerMenuGroups = useMemo<ComposerModelMenuGroup[]>(() => {
    const seen = new Set<string>()
    // Provider groups have already been filtered by the main process using
    // each provider's URL. Never apply official DeepSeek rules to custom groups.
    const sourceGroups: ComposerModelMenuGroup[] = composerModelGroups.map((group) => ({
      providerId: group.providerId,
      label: group.label,
      configured: group.configured,
      modelIds: group.modelIds.filter((id) => isVisibleComposerModelIdForProvider(id, group.providerId))
    }))
    if (currentProviderId && currentModel && currentModel !== 'auto') {
      const group = sourceGroups.find((item) => item.providerId === currentProviderId)
      if (group) group.modelIds.push(currentModel)
      else sourceGroups.push({ providerId: currentProviderId, label: currentProviderId, modelIds: [currentModel] })
    }
    const groups = sourceGroups
      .map((group) => {
        const groupSeen = new Set<string>()
        const ids = group.modelIds
          .map((id) => id.trim())
          .filter((id) => {
            if (!id || groupSeen.has(id)) return false
            groupSeen.add(id)
            seen.add(id)
            return true
          })
        return {
          ...group,
          label: group.label.trim() || group.providerId,
          modelIds: ids
        }
      })
      .filter((group) => group.modelIds.length > 0)
    const ungrouped = modelOptions.filter((id) => id !== 'auto' && !seen.has(id))
    if (ungrouped.length > 0) {
      groups.push({
        providerId: UNGROUPED_MODEL_PROVIDER_ID,
        label: t('composerModel'),
        modelIds: ungrouped
      })
    }
    return groups
  }, [composerModelGroups, currentModel, currentProviderId, modelOptions, t])
  const modelSupportsReasoning = modelSupportsReasoningEffort(currentModel)
  const reasoningEnabled = Boolean(onComposerReasoningEffortChange) && modelSupportsReasoning
  const currentReasoning = normalizeComposerReasoningEffort(composerReasoningEffort)
  const currentReasoningLabel = t(reasoningLabelKey(currentReasoning))
  const visibleCurrentModel = currentModel
  const providerLabel = composerProviderId
    ? composerModelGroups.find((group) => group.providerId === composerProviderId)?.label || composerProviderId
    : ''
  const modelDisplayName = fullModelLabel(visibleCurrentModel, t('autoLabel'))
  const modelLabel =
    providerLabel && modelDisplayName.toLowerCase().startsWith(providerLabel.trim().toLowerCase())
      ? modelDisplayName
      : [providerLabel, modelDisplayName].filter(Boolean).join(' / ')
  const rawIdHint =
    visibleCurrentModel &&
    visibleCurrentModel.toLowerCase() !== 'auto' &&
    modelDisplayName !== visibleCurrentModel
      ? ` (${visibleCurrentModel})`
      : ''
  const controlsTitle = reasoningEnabled
    ? `${modelLabel}${rawIdHint} / ${currentReasoningLabel}`
    : `${modelLabel}${rawIdHint}`
  const selectedProviderId = currentProviderId ?? null
  const comboboxWidthClass = stretch
    ? 'min-w-0 flex-1 max-w-[284px]'
    : compact
      ? 'w-full max-w-[184px] min-w-[96px] shrink'
      : 'w-full max-w-[248px] min-w-[116px] shrink'

  useEffect(() => {
    if (!canChangeModel) setMenuOpen(false)
  }, [canChangeModel])

  useEffect(() => {
    const justOpened = menuOpen && !wasMenuOpenRef.current
    wasMenuOpenRef.current = menuOpen
    if (!menuOpen) {
      setActiveProviderId(null)
      return
    }
    if (justOpened && providerMenuGroups.length > 1) {
      const preferred =
        providerMenuGroups.find((group) => group.providerId === selectedProviderId) ??
        providerMenuGroups.find((group) => currentModel && group.modelIds.includes(currentModel)) ??
        providerMenuGroups.find((group) => group.configured !== false) ??
        providerMenuGroups[0]
      setActiveProviderId(preferred?.providerId ?? null)
    }
  }, [currentModel, menuOpen, providerMenuGroups, selectedProviderId])

  const closeMenu = (): void => {
    setMenuOpen(false)
    pickerRef.current?.focus({ preventScroll: true })
  }

  const renderModelRow = (
    model: string,
    group: ComposerModelMenuGroup
  ): ReactElement => {
    const info = describeComposerModel(model, t)
    const isUnconfigured = group.configured === false
    const isSelected =
      currentModel === model &&
      (providerMenuGroups.length === 1
        ? (!selectedProviderId || selectedProviderId === group.providerId || group.providerId === UNGROUPED_MODEL_PROVIDER_ID)
        : selectedProviderId === group.providerId)
    return (
      <PickerRow
        key={`${group.providerId}:${model}`}
        selected={isSelected}
        dimmed={isUnconfigured}
        title={info.label}
        subtitle={info.label !== model ? model : undefined}
        tags={info.tags}
        badge={isUnconfigured && providerMenuGroups.length === 1 ? t('composerProviderMissingKey') : undefined}
        onClick={() => {
          onComposerModelChange(model, group.providerId === UNGROUPED_MODEL_PROVIDER_ID ? undefined : group.providerId)
          closeMenu()
        }}
      />
    )
  }

  const renderMenu = (): ReactElement => (
    <AnchoredMenu id={menuId} open={menuOpen && canChangeModel} onOpenChange={setMenuOpen}
      anchorRef={pickerRef} label={t('composerModelControls')} width={320} maxHeight={460} align="end">
      {reasoningEnabled ? (
        <>
          <MenuSectionTitle icon={<Brain className="h-3.5 w-3.5" strokeWidth={1.9} />}>
            {t('composerReasoning')}
          </MenuSectionTitle>
          <div className="grid grid-cols-5 gap-1">
            {REASONING_OPTIONS.map((option) => (
              <ReasoningChip
                key={option.id}
                selected={currentReasoning === option.id}
                title={t(option.labelKey)}
                onClick={() => {
                  onComposerReasoningEffortChange?.(option.id)
                  closeMenu()
                }}
              />
            ))}
          </div>
          <MenuSeparator />
        </>
      ) : null}
      <MenuSectionTitle icon={<Gauge className="h-3.5 w-3.5" strokeWidth={1.9} />}>
        {t('composerModel')}
      </MenuSectionTitle>
      <PickerRow selected={!composerModel.trim() || composerModel.trim() === 'auto'} title={t('autoLabel')}
        onClick={() => { onComposerModelChange('auto'); closeMenu() }} />
      {providerMenuGroups.length === 1 ? (
        <div role="group" aria-label={providerMenuGroups[0]!.label} className="mt-0.5 space-y-0.5">
          {providerMenuGroups[0]!.modelIds.map((model) => renderModelRow(model, providerMenuGroups[0]!))}
        </div>
      ) : (
        providerMenuGroups.map((group, index) => (
          <div key={group.providerId}>
            <ProviderRow
              active={activeProviderId === group.providerId}
              selected={selectedProviderId === group.providerId}
              dimmed={group.configured === false}
              badge={group.configured === false ? t('composerProviderMissingKey') : undefined}
              title={group.label}
              subtitle={selectedProviderId === group.providerId ? formatComposerModelDisplayName(currentModel) : ''}
              controls={`${menuId}-provider-${index}`}
              onClick={() => setActiveProviderId((previous) => previous === group.providerId ? null : group.providerId)}
            />
            {activeProviderId === group.providerId ? (
              <div id={`${menuId}-provider-${index}`} role="group" aria-label={group.label} className="mb-1 ml-2 border-l border-ds-border-muted pl-1.5">
                {group.modelIds.map((model) => renderModelRow(model, group))}
              </div>
            ) : null}
          </div>
        ))
      )}
    </AnchoredMenu>
  )

  if (mode === 'combobox') {
    return (
      <div
        className={`ds-composer-model-picker ds-no-drag relative flex ${compact ? 'h-7' : 'h-8'} items-center rounded-lg transition ${comboboxWidthClass} ${
          canChangeModel ? 'text-ds-muted hover:bg-ds-hover hover:text-ds-ink' : 'text-ds-faint'
        }`}
        data-model-id={visibleCurrentModel || 'auto'}
        title={controlsTitle}
      >
        <span className="sr-only">{t('composerModel')}</span>
        <button
          ref={pickerRef}
          type="button"
          disabled={!canChangeModel}
          onClick={() => setMenuOpen((open) => !open)}
          title={controlsTitle}
          aria-expanded={menuOpen}
          aria-haspopup="menu"
          aria-controls={menuOpen ? menuId : undefined}
          onKeyDown={event => { if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setMenuOpen(true) } }}
          aria-label={t('composerModelControls')}
          className={`flex ${compact ? 'h-7 pl-2 pr-1 text-[11.5px]' : 'h-8 pl-2.5 pr-1 text-[12px]'} min-w-0 flex-1 items-center justify-end gap-1 rounded-lg border border-ds-border-muted bg-ds-card font-medium outline-none transition ${
            canChangeModel
              ? 'text-current focus-visible:ring-2 focus-visible:ring-accent/25'
              : 'cursor-not-allowed text-ds-faint'
          }`}
        >
          <span className="min-w-0 truncate text-right">
            {modelLabel}
          </span>
          {reasoningEnabled ? (
            <>
              <span aria-hidden="true" className="shrink-0 text-ds-faint/60">·</span>
              <span className={`shrink-0 whitespace-nowrap ${compact ? 'text-[11px]' : 'text-[11.5px]'} font-semibold text-ds-faint`}>
                {currentReasoningLabel}
              </span>
            </>
          ) : null}
          <span className={`mr-0.5 flex ${compact ? 'h-5 w-5' : 'h-6 w-6'} shrink-0 items-center justify-center rounded-md text-ds-faint`}>
            <ChevronDown className="h-3.5 w-3.5" strokeWidth={1.8} />
          </span>
        </button>
        {renderMenu()}
      </div>
    )
  }

  return (
    <div
      className={`ds-composer-model-picker ds-no-drag relative ${compact ? 'h-7 max-w-[148px]' : 'h-8 max-w-[260px]'} min-w-0 shrink items-center rounded-lg transition ${
        canChangeModel ? 'text-ds-muted hover:bg-ds-hover hover:text-ds-ink' : 'text-ds-faint'
      }`}
      data-model-id={visibleCurrentModel || 'auto'}
    >
      <button
        ref={pickerRef}
        type="button"
        disabled={!canChangeModel}
        onClick={() => setMenuOpen((open) => !open)}
        className={`flex ${compact ? 'h-7 gap-1 px-2 text-[11.5px]' : 'h-8 gap-1.5 px-2.5 text-[12px]'} min-w-0 max-w-full items-center rounded-lg border border-ds-border-muted bg-ds-card font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:cursor-not-allowed ${
          canChangeModel ? 'hover:bg-ds-hover' : ''
        }`}
        aria-expanded={menuOpen}
        aria-haspopup="menu"
        aria-controls={menuOpen ? menuId : undefined}
        onKeyDown={event => { if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setMenuOpen(true) } }}
        aria-label={t('composerModelControls')}
        title={controlsTitle}
      >
        <Brain className="h-3.5 w-3.5 shrink-0 text-ds-faint" strokeWidth={1.8} />
        <span className="min-w-0 truncate">{modelLabel}</span>
        {reasoningEnabled ? (
          <>
            <span aria-hidden="true" className="shrink-0 text-ds-faint/60">·</span>
            <span className="shrink-0 whitespace-nowrap text-ds-faint">
              {t(reasoningLabelKey(currentReasoning))}
            </span>
          </>
        ) : null}
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ds-faint" strokeWidth={1.8} />
      </button>

      {renderMenu()}
    </div>
  )
}

export function normalizeComposerReasoningEffort(value: string | undefined): ComposerReasoningEffort {
  switch (value?.trim().toLowerCase()) {
    case 'off':
    case 'low':
    case 'medium':
    case 'high':
    case 'max':
      return value.trim().toLowerCase() as ComposerReasoningEffort
    default:
      return 'max'
  }
}

export function composerReasoningEffortRequestValue(
  value: ComposerReasoningEffort
): string {
  return value
}

function reasoningLabelKey(value: ComposerReasoningEffort): string {
  return REASONING_OPTIONS.find((option) => option.id === value)?.labelKey ?? 'composerReasoningMax'
}

function fullModelLabel(model: string, autoLabel: string): string {
  const trimmed = model.trim()
  if (!trimmed || trimmed.toLowerCase() === 'auto') return autoLabel
  return formatComposerModelDisplayName(trimmed)
}

function MenuSectionTitle({
  children,
  icon
}: {
  children: string
  icon: ReactElement
}): ReactElement {
  return (
    <div className="flex h-8 items-center gap-2 px-2 text-[12px] font-bold uppercase tracking-[0.08em] text-ds-faint">
      {icon}
      <span>{children}</span>
    </div>
  )
}

function MenuSeparator(): ReactElement {
  return <div className="my-2 h-px bg-ds-border-muted" />
}

function ReasoningChip({
  selected,
  title,
  onClick
}: {
  selected: boolean
  title: string
  onClick: () => void
}): ReactElement {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={selected}
      onClick={onClick}
      className={`flex min-h-8 items-center justify-center rounded-lg px-1.5 py-1 text-[12px] font-semibold transition ${
        selected
          ? 'bg-accent/12 text-accent'
          : 'text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
      }`}
    >
      <span className="truncate">{title}</span>
    </button>
  )
}

function PickerRow({
  selected,
  dimmed = false,
  title,
  subtitle,
  tags,
  badge,
  onClick
}: {
  selected: boolean
  dimmed?: boolean
  title: string
  subtitle?: string
  tags?: string[]
  badge?: string
  onClick: () => void
}): ReactElement {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={selected}
      onClick={onClick}
      className={`flex min-h-9 w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${
        dimmed ? 'opacity-60' : ''
      } ${
        selected
          ? 'bg-ds-hover text-ds-ink'
          : 'text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
      }`}
    >
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="break-words text-[13px] font-semibold">{title}</span>
          {badge ? (
            <span className="shrink-0 rounded-full border border-ds-border-muted bg-ds-subtle px-1.5 py-0.5 text-[10px] font-medium text-ds-faint">
              {badge}
            </span>
          ) : null}
        </span>
        {subtitle || (tags && tags.length > 0) ? (
          <span className="mt-0.5 flex flex-wrap items-center gap-1">
            {subtitle ? (
              <span className="font-mono text-[11px] font-normal text-ds-faint">{subtitle}</span>
            ) : null}
            {tags?.map((tag) => (
              <span
                key={tag}
                className="rounded border border-ds-border-muted bg-ds-subtle px-1 py-0 text-[10px] font-medium leading-4 text-ds-faint"
              >
                {tag}
              </span>
            ))}
          </span>
        ) : null}
      </span>
      {selected ? <Check className="h-4 w-4 shrink-0 text-accent" strokeWidth={2} /> : null}
    </button>
  )
}

function ProviderRow({
  active,
  selected,
  dimmed = false,
  badge,
  title,
  subtitle,
  controls,
  onClick
}: {
  active: boolean
  selected: boolean
  dimmed?: boolean
  badge?: string
  title: string
  subtitle: string
  controls: string
  onClick: () => void
}): ReactElement {
  return (
    <button
      type="button"
      role="menuitem"
      aria-expanded={active}
      aria-controls={active ? controls : undefined}
      onClick={onClick}
      className={`flex min-h-9 w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${
        dimmed ? 'opacity-60' : ''
      } ${
        active
          ? 'bg-ds-hover text-ds-ink'
          : selected
            ? 'text-ds-ink hover:bg-ds-hover'
            : 'text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
      }`}
    >
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="break-words text-[13px] font-semibold">{title}</span>
          {badge ? (
            <span className="shrink-0 rounded-full border border-ds-border-muted bg-ds-subtle px-1.5 py-0.5 text-[10px] font-medium text-ds-faint">
              {badge}
            </span>
          ) : null}
        </span>
        {subtitle ? (
          <span className="block break-words text-[11.5px] font-medium text-ds-faint">{subtitle}</span>
        ) : null}
      </span>
      <ChevronRight className={`h-4 w-4 shrink-0 text-ds-faint transition-transform ${active ? 'rotate-90' : ''}`} strokeWidth={1.8} />
    </button>
  )
}
