import { useEffect, useState, type ReactElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  ApprovalPolicy,
  AppSettingsV1,
  ModelProviderProfileV1,
  SandboxMode
} from '@shared/app-settings'
import {
  DEFAULT_MODEL_PROVIDER_ID,
  DEFAULT_WRITE_INLINE_COMPLETION_BASE_URL,
  DEFAULT_WRITE_INLINE_COMPLETION_MAX_TOKENS,
  DEFAULT_WRITE_INLINE_COMPLETION_MODEL,
  DEFAULT_WRITE_INLINE_LONG_COMPLETION_MAX_TOKENS,
  DEFAULT_MANAGED_RUNTIME_DATA_DIR,
  DEFAULT_MANAGED_RUNTIME_MODEL,
  WRITE_INLINE_COMPLETION_MODEL_IDS,
  defaultModelProviderSettings,
  isManagedRuntimeInsecure,
} from '@shared/app-settings'
import { isVisibleComposerModelIdForProvider } from '@shared/default-composer-models'
import {
  PERMISSION_PRESETS,
  inferPermissionPreset,
  permissionPresetSpec,
  type PermissionPresetId
} from '@shared/permission-presets'
import type { GuiUpdateChannel } from '@shared/gui-update'
import type { SkillRootId } from '../lib/skill-root-preference'
import { Ban, Check, CheckCircle2, ChevronDown, Eye, FolderOpen, Loader2, RefreshCw, Settings, ShieldCheck, Sparkles, Trash2 } from 'lucide-react'
import { GuiUpdateControl } from './settings-gui-update'
import { AgentProfileCenter } from './agent-profile-center'
import {
  InlineNoticeView,
  SecretInput,
  SectionJumpButton,
  SettingsCard,
  SettingRow,
  Toggle
} from './settings-controls'
import { AccessibleSelect } from './ui/AccessibleSelect'
import { formatCompactNumber, formatCost } from '../hooks/use-thread-usage'
import { parseUsageResponse } from '../hooks/usage-response'

export { modelProvidersSettingsPatch } from './settings-section-providers'

function PptMasterPythonEnvSetting(): ReactElement {
  const { t } = useTranslation('common')
  const [status, setStatus] = useState<{
    exists: boolean
    pythonPath: string
    venvRoot: string
    requirementsPath: string
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [progress, setProgress] = useState<string | null>(null)

  useEffect(() => {
    const statusApi = window.workwise?.pptMasterPythonEnvStatus
    if (statusApi) {
      void statusApi().then(setStatus).catch(() => undefined)
    }
    const onProgress = window.workwise?.onPptMasterPythonEnvProgress
    const unsubscribe = onProgress?.((item) => {
      setProgress(item.message)
      if (item.phase === 'done' || item.phase === 'error') {
        setBusy(false)
        setMessage(item.message)
        const refresh = window.workwise?.pptMasterPythonEnvStatus
        if (refresh) void refresh().then(setStatus).catch(() => undefined)
      }
    })
    return () => unsubscribe?.()
  }, [])

  const prepare = async (): Promise<void> => {
    if (typeof window === 'undefined' || !window.workwise?.pptMasterPythonEnsure) return
    setBusy(true)
    setMessage(null)
    setProgress(null)
    try {
      const result = await window.workwise.pptMasterPythonEnsure()
      setMessage(result.message)
      const statusApi = window.workwise?.pptMasterPythonEnvStatus
      if (statusApi) setStatus(await statusApi())
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const apiAvailable = typeof window !== 'undefined' && Boolean(window.workwise?.pptMasterPythonEnsure)

  return (
    <SettingRow
      title={t('pptPythonEnvTitle')}
      description={t('pptPythonEnvDesc')}
      control={
        <div className="flex flex-col items-end gap-1.5">
          <button
            type="button"
            disabled={busy || !apiAvailable}
            onClick={() => void prepare()}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[12px] font-semibold text-ds-ink transition hover:border-accent/40 hover:text-accent disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : status?.exists ? <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" /> : null}
            {busy ? t('pptPythonEnvPreparing') : status?.exists ? t('pptPythonEnvReady') : t('pptPythonEnvPrepare')}
          </button>
          {status ? (
            <span className="text-[10.5px] text-ds-faint">{t('pptPythonEnvPath', { path: status.pythonPath })}</span>
          ) : null}
          {progress || message ? (
            <span className="max-w-[220px] truncate text-right text-[10.5px] text-ds-faint" title={progress ?? message ?? ''}>
              {progress ?? message}
            </span>
          ) : null}
        </div>
      }
    />
  )
}

function statusPill(status: string | undefined): string {
  if (status === 'available') return 'border-emerald-400/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-200'
  if (status === 'disabled') return 'border-ds-border-muted bg-ds-card text-ds-faint'
  return 'border-red-300/50 bg-red-500/10 text-red-700 dark:text-red-200'
}

function compactList(values: unknown, empty: string): string {
  if (!Array.isArray(values) || values.length === 0) return empty
  return values
    .map((value) => typeof value === 'string' ? value : JSON.stringify(value))
    .slice(0, 4)
    .join(', ')
}

type TokenEconomySavingsSummary = {
  tokens: number
  costUsd: number
  costCny: number | null
}

type TokenEconomySavingsState = {
  loading: boolean
  loaded: boolean
  summary: TokenEconomySavingsSummary | null
}

const EMPTY_TOKEN_ECONOMY_SAVINGS_STATE: TokenEconomySavingsState = {
  loading: false,
  loaded: false,
  summary: null
}

type ModelContextProfileSummary = {
  modelLabel: string
  contextWindowLabel: string
  softThresholdLabel: string
  hardThresholdLabel: string
  sourceLabelKey: string
}

type BuiltInModelContextProfile = {
  modelLabel: string
  contextWindowTokens: number
  softThreshold: number
  hardThreshold: number
}

const DEEPSEEK_V4_CONTEXT_PROFILE = {
  contextWindowTokens: 1_000_000,
  softThreshold: 820_000,
  hardThreshold: 920_000
}

function formatTokenNumber(value: number): string {
  return new Intl.NumberFormat('en-US').format(value)
}

function normalizeModelId(model: string | undefined): string {
  const normalized = model?.trim().toLowerCase() ?? ''
  return normalized === 'auto' ? '' : normalized
}

function knownModelContextProfile(input: string | undefined): BuiltInModelContextProfile | null {
  const normalized = normalizeModelId(input)
  if (!normalized) return null
  const shortName = normalized.includes('/') ? normalized.slice(normalized.lastIndexOf('/') + 1) : normalized
  const deepseekExact = [
    'deepseek-flash',
    'deepseek-flash-1214',
    'deepseek-pro',
    'deepseek-v4-pro',
    'deepseek-v4-flash',
    'deepseek-v4-flash-vision-exp',
    'deepseek-chat',
    'deepseek-reasoner'
  ].find((modelId) => shortName === modelId)
  if (deepseekExact) {
    return {
      modelLabel: deepseekExact,
      ...DEEPSEEK_V4_CONTEXT_PROFILE
    }
  }
  const familyProfile = (contextWindowTokens: number): BuiltInModelContextProfile => ({
    modelLabel: input?.trim() || shortName,
    contextWindowTokens,
    softThreshold: Math.floor(contextWindowTokens * 0.8),
    hardThreshold: Math.floor(contextWindowTokens * 0.9)
  })
  if (/^claude-(?:3|4|sonnet|opus|haiku)/.test(shortName)) {
    return familyProfile(200_000)
  }
  if (/^(?:gpt-4\.1|gpt-5)/.test(shortName)) {
    return familyProfile(256_000)
  }
  if (/^(?:gpt-4o|o1|o3|o4)/.test(shortName)) {
    return familyProfile(128_000)
  }
  if (/^gemini-(?:1\.5|2|3)/.test(shortName)) {
    return familyProfile(1_000_000)
  }
  if (/^(?:mimo-|qwen|qwq|glm-4|glm-5|kimi|moonshot|minimax|doubao|step-)/.test(shortName)) {
    return familyProfile(128_000)
  }
  return null
}

function modelContextProfileSummary(input: {
  model: string | undefined
  fallbackSoftThreshold: number
  fallbackHardThreshold: number
}): ModelContextProfileSummary {
  const known = knownModelContextProfile(input.model)
  if (known) {
    return {
      modelLabel: known.modelLabel,
      contextWindowLabel: formatTokenNumber(known.contextWindowTokens),
      softThresholdLabel: formatTokenNumber(known.softThreshold),
      hardThresholdLabel: formatTokenNumber(known.hardThreshold),
      sourceLabelKey: 'kunModelContextSourceBuiltIn'
    }
  }
  const model = input.model?.trim() || 'auto'
  return {
    modelLabel: model,
    contextWindowLabel: 'models.profiles',
    softThresholdLabel: formatTokenNumber(input.fallbackSoftThreshold),
    hardThresholdLabel: formatTokenNumber(input.fallbackHardThreshold),
    sourceLabelKey: 'kunModelContextSourceFallback'
  }
}

function usageNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

async function loadTokenEconomySavingsSummary(): Promise<TokenEconomySavingsSummary | null> {
  if (typeof window === 'undefined' || typeof window.workwise?.runtimeRequest !== 'function') return null
  const response = await window.workwise.runtimeRequest('/v1/usage?group_by=thread', 'GET')
  if (!response.ok || !response.body.trim()) return null
  const parsed = parseUsageResponse<{ totals?: Record<string, unknown> }>(response.body, 'token economy usage')
  const totals = parsed.totals ?? {}
  const tokens = usageNumber(totals.token_economy_savings_tokens)
  const costUsd = usageNumber(totals.token_economy_savings_usd)
  const costCny =
    typeof totals.token_economy_savings_cny === 'number' && Number.isFinite(totals.token_economy_savings_cny)
      ? totals.token_economy_savings_cny
    : null
  if (tokens <= 0 && costUsd <= 0 && (costCny ?? 0) <= 0) return null
  return { tokens, costUsd, costCny }
}

function AdvancedSettingsDisclosure({
  title,
  description,
  children
}: {
  title: string
  description?: string
  children: ReactNode
}): ReactElement {
  return (
    <details className="group overflow-hidden rounded-xl border border-ds-border-muted bg-ds-main/35">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-ds-hover/70 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0">
          <span className="block text-[13px] font-semibold text-ds-ink">{title}</span>
          {description ? (
            <span className="mt-1 block text-[12.5px] leading-5 text-ds-faint">{description}</span>
          ) : null}
        </span>
        <ChevronDown className="h-4 w-4 shrink-0 text-ds-faint transition group-open:rotate-180" strokeWidth={1.9} />
      </summary>
      <div className="border-t border-ds-border-muted bg-ds-card/45">{children}</div>
    </details>
  )
}

export function AgentsSettingsSection({ ctx }: { ctx: Record<string, any> }): ReactElement {
  const {
    t,
    tCommon,
    form,
    kun,
    update,
    updateKun,
    showRuntimeToken,
    setShowRuntimeToken,
    portError,
    selectControlClass,
    openOnboardingPreview,
    pickWorkspace,
    resetWorkspaceToDefault,
    workspacePickerError,
    guiUpdateInfo,
    checkingGuiUpdate,
    downloadingGuiUpdate,
    installingGuiUpdate,
    guiUpdateDownloaded,
    guiUpdateProgress,
    guiUpdateError,
    checkGuiUpdate,
    downloadGuiUpdate,
    installGuiUpdate,
    logPath,
    logDirOpenError,
    setLogDirOpenError,
    pickWriteWorkspace,
    resetWriteWorkspaceToDefault,
    writeWorkspacePickerError,
    writeInlineBaseUrlInherited,
    effectiveWriteInlineBaseUrl,
    writeInlineModelInherited,
    effectiveWriteInlineModel,
    setWriteDebugModalOpen,
    loadWriteDebugEntries,
    scrollToAgentSection,
    agentsSectionRef,
    skillSectionRef,
    mcpSectionRef,
    permissionsSectionRef,
    selectedSkillRoot,
    skillRootOptions,
    skillRootId,
    setSkillRootId,
    skillNotice,
    openSkillRoot,
    openPlugins,
    mcpConfigPath,
    mcpConfigExists,
    mcpConfigText,
    setMcpConfigText,
    mcpLoading,
    mcpBusy,
    mcpNotice,
    saveMcpConfig,
    loadMcpConfig,
    openMcpConfigDir,
    runtimeInfo,
    toolDiagnostics,
    memoryRecords,
    runtimeDiagnosticsBusy,
    runtimeDiagnosticsNotice,
    refreshKunDiagnostics,
    disableMemoryRecord,
    deleteMemoryRecord,
    pickClawWorkspace,
    resetClawWorkspaceToDefault,
    clawWorkspacePickerError,
    splitSettingsList,
    listSettingsText
  } = ctx
  const mcpSearch = kun.mcpSearch ?? {
    enabled: false,
    mode: 'auto',
    autoThresholdToolCount: 24,
    topKDefault: 5,
    topKMax: 10,
    minScore: 0.15
  }
  const tokenEconomyDefaults = {
    enabled: false,
    compressToolDescriptions: true,
    compressToolResults: true,
    conciseResponses: true,
    historyHygiene: {
      maxToolResultLines: 320,
      maxToolResultBytes: 32768,
      maxToolResultTokens: 8000,
      maxToolArgumentStringBytes: 8192,
      maxToolArgumentStringTokens: 2000,
      maxArrayItems: 80
    }
  }
  const tokenEconomy = {
    ...tokenEconomyDefaults,
    ...(kun.tokenEconomy ?? {}),
    enabled: kun.tokenEconomy?.enabled ?? kun.tokenEconomyMode ?? false,
    historyHygiene: {
      ...tokenEconomyDefaults.historyHygiene,
      ...(kun.tokenEconomy?.historyHygiene ?? {})
    }
  }
  const [tokenEconomySavingsState, setTokenEconomySavingsState] =
    useState<TokenEconomySavingsState>(EMPTY_TOKEN_ECONOMY_SAVINGS_STATE)
  useEffect(() => {
    let cancelled = false
    if (!tokenEconomy.enabled) {
      setTokenEconomySavingsState(EMPTY_TOKEN_ECONOMY_SAVINGS_STATE)
      return
    }
    setTokenEconomySavingsState((current) => ({ ...current, loading: true }))
    void loadTokenEconomySavingsSummary()
      .then((summary) => {
        if (!cancelled) setTokenEconomySavingsState({ loading: false, loaded: true, summary })
      })
      .catch(() => {
        if (!cancelled) setTokenEconomySavingsState({ loading: false, loaded: true, summary: null })
      })
    return () => {
      cancelled = true
    }
  }, [tokenEconomy.enabled])
  const tokenEconomySavings = tokenEconomySavingsState.summary
  const settingsLocale = typeof form?.locale === 'string' ? form.locale : undefined
  const storage = kun.storage ?? {
    backend: 'hybrid',
    sqlitePath: ''
  }
  const contextCompaction = kun.contextCompaction ?? {
    defaultSoftThreshold: 16000,
    defaultHardThreshold: 24000,
    summaryMode: 'heuristic',
    summaryTimeoutMs: 15000,
    summaryMaxTokens: 1200,
    summaryInputMaxBytes: 98304
  }
  const modelContext = modelContextProfileSummary({
    model: kun.model,
    fallbackSoftThreshold: contextCompaction.defaultSoftThreshold,
    fallbackHardThreshold: contextCompaction.defaultHardThreshold
  })
  const runtimeTuning = kun.runtimeTuning ?? {
    toolStorm: {
      enabled: true,
      windowSize: 8,
      threshold: 3
    },
    toolArgumentRepair: {
      maxStringBytes: 524288
    }
  }
  const visionEvidence = kun.visionEvidence ?? {
    enabled: false,
    endpoint: '',
    timeoutMs: 120000,
    analyzer: 'workwise-vision-evidence'
  }
  const visionEvidenceRuntime = runtimeInfo?.capabilities?.visionEvidence
  const visionEvidenceUnavailable = !visionEvidence.enabled ||
    !visionEvidence.endpoint.trim() ||
    visionEvidenceRuntime?.available === false
  const visionEvidenceUnavailableReason = visionEvidence.enabled && visionEvidence.endpoint.trim()
    ? visionEvidenceRuntime?.reason
    : undefined
  const updateMcpSearch = (patch: Record<string, unknown>): void => {
    updateKun({
      mcpSearch: {
        ...mcpSearch,
        ...patch
      }
    })
  }
  const updateTokenEconomy = (patch: Record<string, unknown>): void => {
    const enabled = typeof patch.enabled === 'boolean' ? patch.enabled : tokenEconomy.enabled
    updateKun({
      tokenEconomyMode: enabled,
      tokenEconomy: {
        ...tokenEconomy,
        ...patch,
        enabled
      }
    })
  }
  const updateHistoryHygiene = (patch: Record<string, unknown>): void => {
    updateTokenEconomy({
      historyHygiene: {
        ...tokenEconomy.historyHygiene,
        ...patch
      }
    })
  }
  const updateStorage = (patch: Record<string, unknown>): void => {
    updateKun({
      storage: {
        ...storage,
        ...patch
      }
    })
  }
  const updateContextCompaction = (patch: Record<string, unknown>): void => {
    updateKun({
      contextCompaction: {
        ...contextCompaction,
        ...patch
      }
    })
  }
  const updateRuntimeTuning = (patch: Record<string, unknown>): void => {
    updateKun({
      runtimeTuning: {
        ...runtimeTuning,
        ...patch
      }
    })
  }
  const updateVisionEvidence = (patch: Record<string, unknown>): void => {
    updateKun({
      visionEvidence: {
        ...visionEvidence,
        ...patch
      }
    })
  }
  const updateToolStorm = (patch: Record<string, unknown>): void => {
    updateRuntimeTuning({
      toolStorm: {
        ...runtimeTuning.toolStorm,
        ...patch
      }
    })
  }
  const updateToolArgumentRepair = (patch: Record<string, unknown>): void => {
    updateRuntimeTuning({
      toolArgumentRepair: {
        ...runtimeTuning.toolArgumentRepair,
        ...patch
      }
    })
  }
  const provider = form.provider ?? defaultModelProviderSettings()
  const modelProviders = provider.providers as ModelProviderProfileV1[]
  const activeProviderId = kun.providerId?.trim() || DEFAULT_MODEL_PROVIDER_ID
  const activeProvider = modelProviders.find((item) => item.id === activeProviderId) ?? modelProviders[0]
  const activeProviderModels = activeProvider?.models ?? []
  const visibleActiveProviderModels = activeProviderModels.filter((model) =>
    isVisibleComposerModelIdForProvider(model, activeProvider?.id)
  )
  const selectKunProvider = (providerId: string): void => {
    const nextProvider = modelProviders.find((item) => item.id === providerId) ?? activeProvider
    const nextModel = nextProvider?.models.includes(kun.model)
      ? kun.model
      : nextProvider?.models[0] ?? kun.model
    updateKun({ providerId, model: nextModel })
  }

  return (
            <>
              <AgentProfileCenter
                workspaceRoot={form.workspaceRoot}
                selectControlClass={selectControlClass}
                t={t}
              />
              <div className="mb-6 flex flex-wrap gap-2">
                <SectionJumpButton label={t('agentsQuickBase')} onClick={() => scrollToAgentSection('agents')} />
                <SectionJumpButton label={t('agentsQuickSkill')} onClick={() => scrollToAgentSection('skill')} />
                <SectionJumpButton label={t('agentsQuickMcp')} onClick={() => scrollToAgentSection('mcp')} />
                <SectionJumpButton
                  label={t('agentsQuickPermissions')}
                  onClick={() => scrollToAgentSection('permissions')}
                />
              </div>

              <div ref={agentsSectionRef}>
                <SettingsCard title={t('agents')}>
                  <SettingRow
                    title={t('autoStart')}
                    description={t('autoStartDesc')}
                    control={
                      <Toggle
                        ariaLabel={t('autoStart')}
                        testId="settings-toggle-auto-start"
                        checked={kun.autoStart}
                        onChange={(v) => updateKun({ autoStart: v })}
                      />
                    }
                  />
                  <SettingRow
                    title={t('kunProvider')}
                    description={t('kunProviderSelectDesc')}
                    control={
                      <AccessibleSelect
                        ariaLabel={t('kunProvider')}
                        testId="settings-select-kun-provider"
                        value={activeProvider?.id ?? DEFAULT_MODEL_PROVIDER_ID}
                        options={modelProviders.map((item) => ({ value: item.id, label: item.name }))}
                        onChange={(providerId) => selectKunProvider(providerId)}
                      />
                    }
                  />
                  <SettingRow
                    title={t('kunModel')}
                    description={t('kunModelDesc')}
                    control={
                      <div className="w-full min-w-0 md:max-w-md">
                        <input
                          aria-label={t('kunModel')}
                          list="kun-model-options"
                          className="w-full min-w-0 rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                          value={kun.model}
                          onChange={(e) => updateKun({ model: e.target.value })}
                        />
                        <datalist id="kun-model-options">
                          {visibleActiveProviderModels.map((model) => (
                            <option
                              key={model}
                              value={model}
                              label={activeProvider?.id === DEFAULT_MODEL_PROVIDER_ID && model === DEFAULT_MANAGED_RUNTIME_MODEL
                                ? t('deepseekV41FlashModelLabel')
                                : model}
                            />
                          ))}
                        </datalist>
                      </div>
                    }
                  />
                  <SettingRow
                    title={t('codePromptPrefix')}
                    description={t('codePromptPrefixDesc')}
                    wideControl
                    control={
                      <textarea
                        aria-label={t('codePromptPrefix')}
                        value={form?.codePromptPrefix ?? ''}
                        onChange={(e) => update({ codePromptPrefix: e.target.value })}
                        placeholder={t('codePromptPrefixPlaceholder')}
                        className="min-h-[110px] w-full resize-y rounded-lg border border-ds-border bg-ds-subtle px-3 py-2.5 text-[13px] leading-6 text-ds-ink outline-none focus:border-accent/40 focus:ring-1 focus:ring-accent/25"
                      />
                    }
                  />
                  <div className="px-3 py-4">
                    <AdvancedSettingsDisclosure
                      title={t('kunAssistantAdvanced')}
                      description={t('kunAssistantAdvancedDesc')}
                    >
                      <div className="divide-y divide-ds-border-muted">
                  <SettingRow
                    title={t('port')}
                    description={t('portDesc')}
                    control={
                      <div>
                        <input
                          aria-label={t('port')}
                          type="number"
                          min={1}
                          max={65535}
                          className={`h-9 w-28 rounded-lg border bg-ds-card px-3 text-[13px] text-ds-ink shadow-sm focus:outline-none focus:ring-1 ${
                            portError
                              ? 'border-red-400 focus:ring-red-300'
                              : 'border-ds-border focus:border-accent/40 focus:ring-accent/30'
                          }`}
                          value={kun.port}
                          onChange={(e) => updateKun({ port: Number(e.target.value) })}
                        />
                        {portError ? (
                          <p className="mt-1 text-[12px] text-red-700 dark:text-red-300">{portError}</p>
                        ) : null}
                      </div>
                    }
                  />
                  <SettingRow
                    title={t('kunBinary')}
                    description={t('kunBinaryDesc')}
                    control={
                      <input
                        aria-label={t('kunBinary')}
                        className="w-full min-w-0 rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30 md:max-w-md"
                        placeholder={t('kunBinaryPlaceholder')}
                        value={kun.binaryPath}
                        onChange={(e) => updateKun({ binaryPath: e.target.value })}
                      />
                    }
                  />
                  <SettingRow
                    title={t('kunDataDir')}
                    description={t('kunDataDirDesc')}
                    control={
                      <input
                        aria-label={t('kunDataDir')}
                        className="w-full min-w-0 rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30 md:max-w-md"
                        placeholder={DEFAULT_MANAGED_RUNTIME_DATA_DIR}
                        value={kun.dataDir}
                        onChange={(e) => updateKun({ dataDir: e.target.value })}
                      />
                    }
                  />
                      </div>
                    </AdvancedSettingsDisclosure>
                  </div>
                  <SettingRow
                    title={t('kunTokenEconomy')}
                    description={t('kunTokenEconomyDesc')}
                    control={
                      <div className="flex min-w-0 flex-col items-start gap-2 sm:items-end">
                        <Toggle
                          ariaLabel={t('kunTokenEconomy')}
                          testId="settings-toggle-token-economy"
                          checked={tokenEconomy.enabled}
                          onChange={(enabled) => updateTokenEconomy({ enabled })}
                        />
                        {tokenEconomy.enabled ? (
                          <div className="max-w-full rounded-lg border border-emerald-400/25 bg-emerald-500/10 px-2.5 py-1.5 text-[12px] font-medium leading-5 text-emerald-700 dark:text-emerald-200">
                            {tokenEconomySavings ? (
                              <span>
                                {t('kunTokenEconomySavings', {
                                  tokens: formatCompactNumber(tokenEconomySavings.tokens),
                                  cost: formatCost(
                                    tokenEconomySavings.costUsd,
                                    settingsLocale,
                                    tokenEconomySavings.costCny
                                  )
                                })}
                              </span>
                            ) : tokenEconomySavingsState.loading ? (
                              <span>{t('kunTokenEconomySavingsLoading')}</span>
                            ) : (
                              <span>{t('kunTokenEconomySavingsEmpty')}</span>
                            )}
                          </div>
                        ) : null}
                      </div>
                    }
                  />
                  <div className="px-3 py-4">
                    <AdvancedSettingsDisclosure
                      title={t('kunTokenEconomyAdvanced')}
                      description={t('kunTokenEconomyAdvancedDesc')}
                    >
                      <div className="divide-y divide-ds-border-muted">
                  <SettingRow
                    title={t('kunTokenEconomyOptions')}
                    description={t('kunTokenEconomyOptionsDesc')}
                    wideControl
                    control={
                      <div className="grid gap-3 sm:grid-cols-3">
                        <label className="flex min-w-0 items-center justify-between gap-3 rounded-xl border border-ds-border bg-ds-card px-3 py-2 text-[13px] font-medium text-ds-muted">
                          <span>{t('kunCompressToolDescriptions')}</span>
                          <Toggle
                            ariaLabel={t('kunCompressToolDescriptions')}
                            checked={tokenEconomy.compressToolDescriptions}
                            disabled={!tokenEconomy.enabled}
                            onChange={(compressToolDescriptions) =>
                              updateTokenEconomy({ compressToolDescriptions })}
                          />
                        </label>
                        <label className="flex min-w-0 items-center justify-between gap-3 rounded-xl border border-ds-border bg-ds-card px-3 py-2 text-[13px] font-medium text-ds-muted">
                          <span>{t('kunCompressToolResults')}</span>
                          <Toggle
                            ariaLabel={t('kunCompressToolResults')}
                            checked={tokenEconomy.compressToolResults}
                            disabled={!tokenEconomy.enabled}
                            onChange={(compressToolResults) =>
                              updateTokenEconomy({ compressToolResults })}
                          />
                        </label>
                        <label className="flex min-w-0 items-center justify-between gap-3 rounded-xl border border-ds-border bg-ds-card px-3 py-2 text-[13px] font-medium text-ds-muted">
                          <span>{t('kunConciseResponses')}</span>
                          <Toggle
                            ariaLabel={t('kunConciseResponses')}
                            checked={tokenEconomy.conciseResponses}
                            disabled={!tokenEconomy.enabled}
                            onChange={(conciseResponses) =>
                              updateTokenEconomy({ conciseResponses })}
                          />
                        </label>
                      </div>
                    }
                  />
                  <SettingRow
                    title={t('kunHistoryHygiene')}
                    description={t('kunHistoryHygieneDesc')}
                    wideControl
                    control={
                      <div className="grid gap-3 sm:grid-cols-3">
                        <label className="flex min-w-0 flex-col gap-1.5 text-[12px] font-medium text-ds-muted">
                          {t('kunHistoryMaxResultLines')}
                          <input
                            type="number"
                            min={1}
                            max={100000}
                            className="rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                            value={tokenEconomy.historyHygiene.maxToolResultLines}
                            onChange={(e) => updateHistoryHygiene({ maxToolResultLines: Number(e.target.value) })}
                          />
                        </label>
                        <label className="flex min-w-0 flex-col gap-1.5 text-[12px] font-medium text-ds-muted">
                          {t('kunHistoryMaxResultBytes')}
                          <input
                            type="number"
                            min={512}
                            max={8388608}
                            step={1024}
                            className="rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                            value={tokenEconomy.historyHygiene.maxToolResultBytes}
                            onChange={(e) => updateHistoryHygiene({ maxToolResultBytes: Number(e.target.value) })}
                          />
                        </label>
                        <label className="flex min-w-0 flex-col gap-1.5 text-[12px] font-medium text-ds-muted">
                          {t('kunHistoryMaxResultTokens')}
                          <input
                            type="number"
                            min={128}
                            max={256000}
                            step={128}
                            className="rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                            value={tokenEconomy.historyHygiene.maxToolResultTokens}
                            onChange={(e) => updateHistoryHygiene({ maxToolResultTokens: Number(e.target.value) })}
                          />
                        </label>
                        <label className="flex min-w-0 flex-col gap-1.5 text-[12px] font-medium text-ds-muted">
                          {t('kunHistoryMaxArgumentBytes')}
                          <input
                            type="number"
                            min={512}
                            max={8388608}
                            step={1024}
                            className="rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                            value={tokenEconomy.historyHygiene.maxToolArgumentStringBytes}
                            onChange={(e) =>
                              updateHistoryHygiene({ maxToolArgumentStringBytes: Number(e.target.value) })}
                          />
                        </label>
                        <label className="flex min-w-0 flex-col gap-1.5 text-[12px] font-medium text-ds-muted">
                          {t('kunHistoryMaxArgumentTokens')}
                          <input
                            type="number"
                            min={128}
                            max={64000}
                            step={128}
                            className="rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                            value={tokenEconomy.historyHygiene.maxToolArgumentStringTokens}
                            onChange={(e) =>
                              updateHistoryHygiene({ maxToolArgumentStringTokens: Number(e.target.value) })}
                          />
                        </label>
                        <label className="flex min-w-0 flex-col gap-1.5 text-[12px] font-medium text-ds-muted">
                          {t('kunHistoryMaxArrayItems')}
                          <input
                            type="number"
                            min={1}
                            max={10000}
                            className="rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                            value={tokenEconomy.historyHygiene.maxArrayItems}
                            onChange={(e) => updateHistoryHygiene({ maxArrayItems: Number(e.target.value) })}
                          />
                        </label>
                      </div>
                    }
                  />
                  <SettingRow
                    title={t('runtimeToken')}
                    description={t('runtimeTokenDesc')}
                    control={
                      <SecretInput
                        ariaLabel={t('runtimeToken')}
                        value={kun.runtimeToken}
                        onChange={(value) => updateKun({ runtimeToken: value })}
                        visible={showRuntimeToken}
                        onToggleVisibility={() => setShowRuntimeToken((value: boolean) => !value)}
                        showLabel={t('showSecret')}
                        hideLabel={t('hideSecret')}
                        className="md:max-w-md"
                      />
                    }
                  />
                  <SettingRow
                    title={t('kunInsecure')}
                    description={
                      kun.runtimeToken.trim()
                        ? t('kunInsecureDesc')
                        : t('kunInsecureForcedDesc')
                    }
                    control={
                      <Toggle
                        ariaLabel={t('kunInsecure')}
                        checked={isManagedRuntimeInsecure(kun)}
                        disabled={!kun.runtimeToken.trim()}
                        onChange={(v) => updateKun({ insecure: v })}
                      />
                    }
                  />
                      </div>
                    </AdvancedSettingsDisclosure>
                  </div>
                </SettingsCard>
              </div>

              <div className="mt-6">
                <SettingsCard title={t('kunAdvanced')}>
                  <div className="px-3 py-4">
                    <AdvancedSettingsDisclosure
                      title={t('kunAdvancedDetails')}
                      description={t('kunAdvancedDetailsDesc')}
                    >
                      <div className="divide-y divide-ds-border-muted">
                  <SettingRow
                    title={t('kunModelContextProfile')}
                    description={t('kunModelContextProfileDesc')}
                    wideControl
                    control={
                      <div className="grid gap-3 sm:grid-cols-4">
                        <div className="min-w-0 rounded-xl border border-ds-border-muted bg-ds-card px-3 py-2">
                          <div className="text-[11px] font-medium uppercase text-ds-faint">
                            {t('kunModelContextModel')}
                          </div>
                          <div className="mt-1 truncate text-[13px] font-semibold text-ds-ink">
                            {modelContext.modelLabel}
                          </div>
                          <div className="mt-1 text-[11px] leading-4 text-ds-muted">
                            {t(modelContext.sourceLabelKey)}
                          </div>
                        </div>
                        <div className="min-w-0 rounded-xl border border-ds-border-muted bg-ds-card px-3 py-2">
                          <div className="text-[11px] font-medium uppercase text-ds-faint">
                            {t('kunModelContextWindow')}
                          </div>
                          <div className="mt-1 truncate text-[13px] font-semibold text-ds-ink">
                            {modelContext.contextWindowLabel}
                          </div>
                        </div>
                        <div className="min-w-0 rounded-xl border border-ds-border-muted bg-ds-card px-3 py-2">
                          <div className="text-[11px] font-medium uppercase text-ds-faint">
                            {t('kunModelContextSoft')}
                          </div>
                          <div className="mt-1 truncate text-[13px] font-semibold text-ds-ink">
                            {modelContext.softThresholdLabel}
                          </div>
                        </div>
                        <div className="min-w-0 rounded-xl border border-ds-border-muted bg-ds-card px-3 py-2">
                          <div className="text-[11px] font-medium uppercase text-ds-faint">
                            {t('kunModelContextHard')}
                          </div>
                          <div className="mt-1 truncate text-[13px] font-semibold text-ds-ink">
                            {modelContext.hardThresholdLabel}
                          </div>
                        </div>
                      </div>
                    }
                  />
                  <SettingRow
                    title={t('kunStorageBackend')}
                    description={t('kunStorageBackendDesc')}
                    control={
                      <AccessibleSelect
                        ariaLabel={t('kunStorageBackend')}
                        testId="settings-select-kun-storage-backend"
                        value={storage.backend}
                        options={[
                          { value: 'hybrid', label: t('kunStorageHybrid') },
                          { value: 'file', label: t('kunStorageFile') }
                        ]}
                        onChange={(backend) => updateStorage({ backend })}
                      />
                    }
                  />
                  <SettingRow
                    title={t('kunStorageSqlitePath')}
                    description={t('kunStorageSqlitePathDesc')}
                    control={
                      <input
                        aria-label={t('kunStorageSqlitePath')}
                        className="w-full min-w-0 rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30 md:max-w-md"
                        value={storage.sqlitePath}
                        disabled={storage.backend !== 'hybrid'}
                        placeholder={t('kunStorageSqlitePathPlaceholder')}
                        onChange={(e) => updateStorage({ sqlitePath: e.target.value })}
                      />
                    }
                  />
                  <SettingRow
                    title={t('kunCompactionThresholds')}
                    description={t('kunCompactionThresholdsDesc')}
                    wideControl
                    control={
                      <div className="grid gap-3 sm:grid-cols-2">
                        <label className="flex min-w-0 flex-col gap-1.5 text-[12px] font-medium text-ds-muted">
                          {t('kunCompactionSoftThreshold')}
                          <input
                            type="number"
                            min={1024}
                            step={1024}
                            className="rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                            value={contextCompaction.defaultSoftThreshold}
                            onChange={(e) => updateContextCompaction({ defaultSoftThreshold: Number(e.target.value) })}
                          />
                        </label>
                        <label className="flex min-w-0 flex-col gap-1.5 text-[12px] font-medium text-ds-muted">
                          {t('kunCompactionHardThreshold')}
                          <input
                            type="number"
                            min={1024}
                            step={1024}
                            className="rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                            value={contextCompaction.defaultHardThreshold}
                            onChange={(e) => updateContextCompaction({ defaultHardThreshold: Number(e.target.value) })}
                          />
                        </label>
                      </div>
                    }
                  />
                  <SettingRow
                    title={t('kunCompactionSummary')}
                    description={t('kunCompactionSummaryDesc')}
                    wideControl
                    control={
                      <div className="grid gap-3 sm:grid-cols-4">
                        <div className="flex min-w-0 flex-col gap-1.5 text-[12px] font-medium text-ds-muted">
                          <span>{t('kunCompactionSummaryMode')}</span>
                          <AccessibleSelect
                            ariaLabel={t('kunCompactionSummaryMode')}
                            testId="settings-select-kun-compaction-summary-mode"
                            value={contextCompaction.summaryMode}
                            options={[
                              { value: 'heuristic', label: t('kunCompactionSummaryHeuristic') },
                              { value: 'model', label: t('kunCompactionSummaryModel') }
                            ]}
                            onChange={(summaryMode) => updateContextCompaction({ summaryMode })}
                          />
                        </div>
                        <label className="flex min-w-0 flex-col gap-1.5 text-[12px] font-medium text-ds-muted">
                          {t('kunCompactionSummaryTimeout')}
                          <input
                            type="number"
                            min={1000}
                            max={120000}
                            step={1000}
                            className="rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                            value={contextCompaction.summaryTimeoutMs}
                            onChange={(e) => updateContextCompaction({ summaryTimeoutMs: Number(e.target.value) })}
                          />
                        </label>
                        <label className="flex min-w-0 flex-col gap-1.5 text-[12px] font-medium text-ds-muted">
                          {t('kunCompactionSummaryMaxTokens')}
                          <input
                            type="number"
                            min={64}
                            max={16000}
                            step={64}
                            className="rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                            value={contextCompaction.summaryMaxTokens}
                            onChange={(e) => updateContextCompaction({ summaryMaxTokens: Number(e.target.value) })}
                          />
                        </label>
                        <label className="flex min-w-0 flex-col gap-1.5 text-[12px] font-medium text-ds-muted">
                          {t('kunCompactionSummaryInputBytes')}
                          <input
                            type="number"
                            min={1024}
                            max={8388608}
                            step={1024}
                            className="rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                            value={contextCompaction.summaryInputMaxBytes}
                            onChange={(e) => updateContextCompaction({ summaryInputMaxBytes: Number(e.target.value) })}
                          />
                        </label>
                      </div>
                    }
                  />
                  <SettingRow
                    title={t('kunToolStorm')}
                    description={t('kunToolStormDesc')}
                    control={
                      <Toggle
                        ariaLabel={t('kunToolStorm')}
                        checked={runtimeTuning.toolStorm.enabled}
                        onChange={(enabled) => updateToolStorm({ enabled })}
                      />
                    }
                  />
                  <SettingRow
                    title={t('kunToolStormLimits')}
                    description={t('kunToolStormLimitsDesc')}
                    wideControl
                    control={
                      <div className="grid gap-3 sm:grid-cols-2">
                        <label className="flex min-w-0 flex-col gap-1.5 text-[12px] font-medium text-ds-muted">
                          {t('kunToolStormWindowSize')}
                          <input
                            type="number"
                            min={1}
                            max={128}
                            className="rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                            value={runtimeTuning.toolStorm.windowSize}
                            disabled={!runtimeTuning.toolStorm.enabled}
                            onChange={(e) => updateToolStorm({ windowSize: Number(e.target.value) })}
                          />
                        </label>
                        <label className="flex min-w-0 flex-col gap-1.5 text-[12px] font-medium text-ds-muted">
                          {t('kunToolStormThreshold')}
                          <input
                            type="number"
                            min={2}
                            max={128}
                            className="rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                            value={runtimeTuning.toolStorm.threshold}
                            disabled={!runtimeTuning.toolStorm.enabled}
                            onChange={(e) => updateToolStorm({ threshold: Number(e.target.value) })}
                          />
                        </label>
                      </div>
                    }
                  />
                  <SettingRow
                    title={t('kunToolArgumentRepair')}
                    description={t('kunToolArgumentRepairDesc')}
                    control={
                      <input
                        aria-label={t('kunToolArgumentRepair')}
                        type="number"
                        min={1024}
                        max={16777216}
                        step={1024}
                        className="w-40 rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                        value={runtimeTuning.toolArgumentRepair.maxStringBytes}
                        onChange={(e) => updateToolArgumentRepair({ maxStringBytes: Number(e.target.value) })}
                      />
                    }
                  />
                  <SettingRow
                    title={t('kunVisionEvidence')}
                    description={t('kunVisionEvidenceDesc')}
                    control={
                      <div className="flex min-w-0 flex-col items-start gap-2 sm:items-end">
                        <Toggle
                          ariaLabel={t('kunVisionEvidence')}
                          checked={visionEvidence.enabled}
                          onChange={(enabled) => updateVisionEvidence({ enabled })}
                        />
                        {visionEvidenceUnavailable ? (
                          <span
                            role="status"
                            className="inline-flex items-center gap-1.5 text-[12px] font-medium text-red-700 dark:text-red-200"
                          >
                            <Ban className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            {t('kunVisionEvidenceUnavailable')}
                            {visionEvidenceUnavailableReason ? `: ${visionEvidenceUnavailableReason}` : ''}
                          </span>
                        ) : null}
                      </div>
                    }
                  />
                  <SettingRow
                    title={t('kunVisionEvidenceEndpoint')}
                    description={t('kunVisionEvidenceEndpointDesc')}
                    wideControl
                    control={
                      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_10rem]">
                        <label className="flex min-w-0 flex-col gap-1.5 text-[12px] font-medium text-ds-muted">
                          {t('kunVisionEvidenceEndpointLabel')}
                          <input
                            type="url"
                            className="min-w-0 rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                            value={visionEvidence.endpoint}
                            placeholder="http://127.0.0.1:4000/analyze"
                            onChange={(e) => updateVisionEvidence({ endpoint: e.target.value })}
                          />
                        </label>
                        <label className="flex min-w-0 flex-col gap-1.5 text-[12px] font-medium text-ds-muted">
                          {t('kunVisionEvidenceTimeout')}
                          <input
                            type="number"
                            min={1000}
                            max={600000}
                            step={1000}
                            className="rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                            value={visionEvidence.timeoutMs}
                            onChange={(e) => updateVisionEvidence({ timeoutMs: Number(e.target.value) })}
                          />
                        </label>
                      </div>
                    }
                  />
                      </div>
                    </AdvancedSettingsDisclosure>
                  </div>
                </SettingsCard>
              </div>

              <div className="mt-6">
                <SettingsCard title={t('kunDiagnostics')}>
                  <div className="px-3 py-4">
                    <AdvancedSettingsDisclosure
                      title={t('kunDiagnosticsAdvanced')}
                      description={t('kunDiagnosticsAdvancedDesc')}
                    >
                      <div className="divide-y divide-ds-border-muted">
                  <SettingRow
                    title={t('kunRuntimeCapabilities')}
                    description={t('kunRuntimeCapabilitiesDesc')}
                    wideControl
                    control={
                      <div className="flex w-full flex-col gap-3">
                        <div className="flex flex-wrap gap-2">
                          {[
                            ['MCP', runtimeInfo?.capabilities?.mcp?.status],
                            ['Web', runtimeInfo?.capabilities?.web?.status],
                            ['Skills', runtimeInfo?.capabilities?.skills?.status],
                            ['Subagents', runtimeInfo?.capabilities?.subagents?.status],
                            ['Images', runtimeInfo?.capabilities?.attachments?.status],
                            ['Memory', runtimeInfo?.capabilities?.memory?.status]
                          ].map(([label, status]) => (
                            <span
                              key={label}
                              className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2.5 py-1 text-[12px] font-semibold ${statusPill(status as string | undefined)}`}
                            >
                              {label}
                              <span className="font-mono text-[11px] opacity-75">{status || 'unknown'}</span>
                            </span>
                          ))}
                        </div>
                        <div className="grid gap-2 text-[12.5px] text-ds-muted sm:grid-cols-2">
                          <div className="rounded-xl border border-ds-border-muted bg-ds-main/40 px-3 py-2">
                            {t('kunRuntimeModel')}: <span className="font-mono text-ds-ink">{runtimeInfo?.capabilities?.model?.id ?? 'unknown'}</span>
                          </div>
                          <div className="rounded-xl border border-ds-border-muted bg-ds-main/40 px-3 py-2">
                            {t('kunRuntimePid')}: <span className="font-mono text-ds-ink">{runtimeInfo?.pid ?? 'unknown'}</span>
                          </div>
                          <div className="rounded-xl border border-ds-border-muted bg-ds-main/40 px-3 py-2">
                            MCP: <span className="font-mono text-ds-ink">{runtimeInfo?.capabilities?.mcp?.connectedServers ?? 0}/{runtimeInfo?.capabilities?.mcp?.configuredServers ?? 0}</span>
                          </div>
                          <div className="rounded-xl border border-ds-border-muted bg-ds-main/40 px-3 py-2">
                            Web: <span className="font-mono text-ds-ink">{runtimeInfo?.capabilities?.web?.provider ?? 'none'}</span>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void refreshKunDiagnostics()}
                            disabled={runtimeDiagnosticsBusy}
                            className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[13px] font-medium text-ds-ink shadow-sm transition hover:bg-ds-hover disabled:cursor-not-allowed disabled:opacity-55"
                          >
                            <RefreshCw className={`h-3.5 w-3.5 ${runtimeDiagnosticsBusy ? 'animate-spin' : ''}`} strokeWidth={1.75} />
                            {t('kunDiagnosticsRefresh')}
                          </button>
                          {runtimeDiagnosticsNotice ? <InlineNoticeView notice={runtimeDiagnosticsNotice} /> : null}
                        </div>
                      </div>
                    }
                  />
                  <SettingRow
                    title={t('kunToolDiagnostics')}
                    description={t('kunToolDiagnosticsDesc')}
                    wideControl
                    control={
                      <div className="grid gap-2 text-[12.5px] text-ds-muted sm:grid-cols-2">
                        <div className="rounded-xl border border-ds-border-muted bg-ds-main/40 px-3 py-2">
                          {t('kunDiagnosticsProviders')}: <span className="font-mono text-ds-ink">{toolDiagnostics?.providers?.length ?? 0}</span>
                        </div>
                        <div className="rounded-xl border border-ds-border-muted bg-ds-main/40 px-3 py-2">
                          {t('kunDiagnosticsMcpServers')}: <span className="font-mono text-ds-ink">{toolDiagnostics?.mcpServers?.length ?? 0}</span>
                        </div>
                        <div className="rounded-xl border border-ds-border-muted bg-ds-main/40 px-3 py-2">
                          {t('kunDiagnosticsSkills')}: <span className="font-mono text-ds-ink">{toolDiagnostics?.skills?.skills?.length ?? 0}</span>
                        </div>
                        <div className="rounded-xl border border-ds-border-muted bg-ds-main/40 px-3 py-2">
                          {t('kunDiagnosticsAttachments')}: <span className="font-mono text-ds-ink">{toolDiagnostics?.attachments?.count ?? 0}</span>
                        </div>
                      </div>
                    }
                  />
                  <SettingRow
                    title={t('runtimeMemoryRecords')}
                    description={t('runtimeMemoryRecordsDesc')}
                    wideControl
                    control={
                      <div className="flex flex-col gap-2">
                        {memoryRecords.length === 0 ? (
                          <div className="rounded-xl border border-ds-border-muted bg-ds-main/40 px-3 py-3 text-[13px] text-ds-faint">
                            {t('runtimeMemoryEmpty')}
                          </div>
                        ) : (
                          memoryRecords.slice(0, 8).map((memory: any) => (
                            <div key={memory.id} className="rounded-xl border border-ds-border-muted bg-ds-main/40 px-3 py-2">
                              <div className="flex min-w-0 items-start justify-between gap-3">
                                <div className="min-w-0">
                                  <div className="truncate text-[13px] font-semibold text-ds-ink">{memory.content}</div>
                                  <div className="mt-1 flex flex-wrap gap-1.5 text-[11px] text-ds-faint">
                                    <span className="font-mono">{memory.scope}</span>
                                    <span className="font-mono">{memory.id}</span>
                                    {memory.disabledAt ? <span>{t('runtimeMemoryDisabled')}</span> : null}
                                    {memory.tags?.length ? <span>{compactList(memory.tags, '')}</span> : null}
                                  </div>
                                </div>
                                <div className="flex shrink-0 items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={Boolean(memory.disabledAt)}
                                    onClick={() => void disableMemoryRecord(memory.id)}
                                    className="rounded-lg p-1.5 text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-45"
                                    aria-label={t('runtimeMemoryDisable')}
                                    title={t('runtimeMemoryDisable')}
                                  >
                                    <Ban className="h-3.5 w-3.5" strokeWidth={1.8} />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void deleteMemoryRecord(memory.id)}
                                    className="rounded-lg p-1.5 text-ds-muted transition hover:bg-red-500/10 hover:text-red-600"
                                    aria-label={t('runtimeMemoryDelete')}
                                    title={t('runtimeMemoryDelete')}
                                  >
                                    <Trash2 className="h-3.5 w-3.5" strokeWidth={1.8} />
                                  </button>
                                </div>
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    }
                  />
                      </div>
                    </AdvancedSettingsDisclosure>
                  </div>
                </SettingsCard>
              </div>

              <div ref={skillSectionRef} className="mt-6">
                <SettingsCard title={t('skill')}>
                  <SettingRow
                    title={t('skillsLocation')}
                    description={t('skillsLocationDesc')}
                    control={
                      <AccessibleSelect
                        ariaLabel={t('skillsLocation')}
                        testId="settings-select-skills-location"
                        value={selectedSkillRoot?.id ?? skillRootId}
                        options={skillRootOptions.map((option: any) => ({
                          value: option.id,
                          label: option.available ? option.label : `${option.label} · ${tCommon('pluginSkillRootNeedsWorkspace')}`,
                          disabled: !option.available
                        }))}
                        onChange={(value) => setSkillRootId(value as SkillRootId)}
                      />
                    }
                  />
                  <SettingRow
                    title={t('skillsPath')}
                    description={t('skillsPathDesc')}
                    control={
                      <div className="w-full min-w-0 rounded-xl border border-ds-border bg-ds-card px-3 py-2 text-[13px] text-ds-muted shadow-sm">
                        <code className="block break-all rounded-lg bg-ds-main/70 px-2 py-1 font-mono text-[12px] text-ds-ink">
                          {selectedSkillRoot?.path || t('skillsRootUnavailable')}
                        </code>
                      </div>
                    }
                  />
                  <SettingRow
                    title={t('skillsScanDirs')}
                    description={t('skillsScanDirsDesc')}
                    wideControl
                    control={
                      <textarea
                        aria-label={t('skillsScanDirs')}
                        value={listSettingsText(form.claw.skills.extraDirs)}
                        onChange={(event) =>
                          update({
                            claw: {
                              skills: {
                                extraDirs: splitSettingsList(event.target.value)
                              }
                            }
                          })
                        }
                        spellCheck={false}
                        placeholder={selectedSkillRoot?.path || '~/.agents/skills'}
                        className="min-h-24 w-full rounded-lg border border-ds-border bg-ds-card px-3.5 py-2.5 font-mono text-[13px] leading-6 text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                      />
                    }
                  />
                  <SettingRow
                    title={t('skillsActions')}
                    description={t('skillsActionsDesc')}
                    wideControl
                    control={
                      <div className="flex w-full flex-col gap-3">
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => void openSkillRoot()}
                            className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[13px] font-medium text-ds-ink shadow-sm transition hover:bg-ds-hover"
                          >
                            <FolderOpen className="h-4 w-4" />
                            {t('skillsOpenRoot')}
                          </button>
                          <button
                            type="button"
                            onClick={() => openPlugins()}
                            className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3 text-[13px] font-medium text-white shadow-sm transition hover:brightness-105"
                          >
                            <Settings className="h-4 w-4" />
                            {t('skillsOpenPlugins')}
                          </button>
                        </div>
                        {skillNotice ? <InlineNoticeView notice={skillNotice} /> : null}
                      </div>
                    }
                  />
                </SettingsCard>
              </div>

              <div ref={mcpSectionRef} className="mt-6">
                <SettingsCard title={t('mcp')}>
                  <SettingRow
                    title={t('mcpSearchEnabled')}
                    description={t('mcpSearchEnabledDesc')}
                    control={
                      <Toggle
                        ariaLabel={t('mcpSearchEnabled')}
                        testId="settings-toggle-mcp-search-enabled"
                        checked={mcpSearch.enabled}
                        onChange={(v) => updateMcpSearch({ enabled: v })}
                      />
                    }
                  />
                  <div className="px-3 py-4">
                    <AdvancedSettingsDisclosure
                      title={t('mcpAdvanced')}
                      description={t('mcpAdvancedDesc')}
                    >
                      <div className="divide-y divide-ds-border-muted">
                  <SettingRow
                    title={t('mcpSearchMode')}
                    description={t('mcpSearchModeDesc')}
                    control={
                      <AccessibleSelect
                        ariaLabel={t('mcpSearchMode')}
                        testId="settings-select-mcp-search-mode"
                        value={mcpSearch.mode}
                        disabled={!mcpSearch.enabled}
                        options={[
                          { value: 'auto', label: t('mcpSearchModeAuto') },
                          { value: 'search', label: t('mcpSearchModeSearch') },
                          { value: 'direct', label: t('mcpSearchModeDirect') }
                        ]}
                        onChange={(mode) => updateMcpSearch({ mode })}
                      />
                    }
                  />
                  <SettingRow
                    title={t('mcpSearchLimits')}
                    description={t('mcpSearchLimitsDesc')}
                    wideControl
                    control={
                      <div className="grid gap-3 sm:grid-cols-4">
                        <label className="flex min-w-0 flex-col gap-1.5 text-[12px] font-medium text-ds-muted">
                          {t('mcpSearchAutoThreshold')}
                          <input
                            type="number"
                            min={1}
                            className="rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                            value={mcpSearch.autoThresholdToolCount}
                            disabled={!mcpSearch.enabled}
                            onChange={(e) => updateMcpSearch({ autoThresholdToolCount: Number(e.target.value) })}
                          />
                        </label>
                        <label className="flex min-w-0 flex-col gap-1.5 text-[12px] font-medium text-ds-muted">
                          {t('mcpSearchTopKDefault')}
                          <input
                            type="number"
                            min={1}
                            className="rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                            value={mcpSearch.topKDefault}
                            disabled={!mcpSearch.enabled}
                            onChange={(e) => updateMcpSearch({ topKDefault: Number(e.target.value) })}
                          />
                        </label>
                        <label className="flex min-w-0 flex-col gap-1.5 text-[12px] font-medium text-ds-muted">
                          {t('mcpSearchTopKMax')}
                          <input
                            type="number"
                            min={1}
                            className="rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                            value={mcpSearch.topKMax}
                            disabled={!mcpSearch.enabled}
                            onChange={(e) => updateMcpSearch({ topKMax: Number(e.target.value) })}
                          />
                        </label>
                        <label className="flex min-w-0 flex-col gap-1.5 text-[12px] font-medium text-ds-muted">
                          {t('mcpSearchMinScore')}
                          <input
                            type="number"
                            min={0}
                            max={1}
                            step={0.01}
                            className="rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                            value={mcpSearch.minScore}
                            disabled={!mcpSearch.enabled}
                            onChange={(e) => updateMcpSearch({ minScore: Number(e.target.value) })}
                          />
                        </label>
                      </div>
                    }
                  />
                  <SettingRow
                    title={t('mcpSearchDiagnostics')}
                    description={t('mcpSearchDiagnosticsDesc')}
                    wideControl
                    control={
                      <div className="grid gap-2 text-[12.5px] text-ds-muted sm:grid-cols-3">
                        <div className="rounded-xl border border-ds-border-muted bg-ds-main/40 px-3 py-2">
                          {t('mcpSearchStatus')}: <span className="font-mono text-ds-ink">{toolDiagnostics?.mcpSearch?.active ? t('mcpSearchActive') : t('mcpSearchInactive')}</span>
                        </div>
                        <div className="rounded-xl border border-ds-border-muted bg-ds-main/40 px-3 py-2">
                          {t('mcpSearchIndexed')}: <span className="font-mono text-ds-ink">{toolDiagnostics?.mcpSearch?.indexedToolCount ?? runtimeInfo?.capabilities?.mcp?.search?.indexedToolCount ?? 0}</span>
                        </div>
                        <div className="rounded-xl border border-ds-border-muted bg-ds-main/40 px-3 py-2">
                          {t('mcpSearchAdvertised')}: <span className="font-mono text-ds-ink">{toolDiagnostics?.mcpSearch?.advertisedToolCount ?? runtimeInfo?.capabilities?.mcp?.search?.advertisedToolCount ?? 0}</span>
                        </div>
                      </div>
                    }
                  />
                  <SettingRow
                    title={t('configFilePath')}
                    description={t('mcpPathDesc')}
                    control={
                      <div className="w-full min-w-0 rounded-xl border border-ds-border bg-ds-card px-3 py-2 text-[13px] text-ds-muted shadow-sm">
                        <code className="block break-all rounded-lg bg-ds-main/70 px-2 py-1 font-mono text-[12px] text-ds-ink">
                          {mcpConfigPath}
                        </code>
                      </div>
                    }
                  />
                  <SettingRow
                    title={t('mcpEditor')}
                    description={t('mcpEditorDesc')}
                    wideControl
                    control={
                      <div className="flex w-full flex-col gap-3">
                        <div className="rounded-xl border border-ds-border bg-ds-main/50 px-3 py-2 text-[12px] leading-5 text-ds-muted">
                          {mcpConfigExists ? t('mcpFileStatusReady') : t('mcpFileStatusMissing')}
                        </div>
                        <textarea
                          aria-label={t('mcpEditor')}
                          value={mcpConfigText}
                          onChange={(e) => setMcpConfigText(e.target.value)}
                          spellCheck={false}
                          placeholder={mcpLoading ? t('loading') : ''}
                          className="min-h-[320px] w-full rounded-lg border border-ds-border bg-ds-card px-3.5 py-2.5 font-mono text-[13px] leading-6 text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                        />
                      </div>
                    }
                  />
                  <SettingRow
                    title={t('mcpActions')}
                    description={t('mcpRuntimeHint')}
                    wideControl
                    control={
                      <div className="flex w-full flex-col gap-3">
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => void saveMcpConfig()}
                            disabled={mcpBusy || mcpLoading}
                            className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3 text-[13px] font-medium text-white shadow-sm transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-55"
                          >
                            {mcpBusy ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
                            ) : null}
                            {t('mcpSave')}
                          </button>
                          <button
                            type="button"
                            onClick={() => void loadMcpConfig()}
                            disabled={mcpBusy || mcpLoading}
                            className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[13px] font-medium text-ds-ink shadow-sm transition hover:bg-ds-hover disabled:cursor-not-allowed disabled:opacity-55"
                          >
                            <RefreshCw className={`h-3.5 w-3.5 ${mcpLoading ? 'animate-spin' : ''}`} strokeWidth={1.75} />
                            {t('mcpReload')}
                          </button>
                          <button
                            type="button"
                            onClick={() => void openMcpConfigDir()}
                            className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[13px] font-medium text-ds-ink shadow-sm transition hover:bg-ds-hover"
                          >
                            <FolderOpen className="h-4 w-4" />
                            {t('mcpOpenDir')}
                          </button>
                        </div>
                        {mcpNotice ? <InlineNoticeView notice={mcpNotice} /> : null}
                      </div>
                    }
                  />
                      </div>
                    </AdvancedSettingsDisclosure>
                  </div>
                </SettingsCard>
              </div>

              <div ref={permissionsSectionRef} className="mt-6">
                <SettingsCard title={t('permissions')}>
                  <div className="px-3 py-4">
                    <div className="text-[14px] font-semibold text-ds-ink">
                      {t('permissionModeTitle', { defaultValue: '权限模式' })}
                    </div>
                    <p className="mt-1 text-[13px] leading-5 text-ds-muted">
                      {t('permissionModeDesc', { defaultValue: '选择 AI 执行文件修改和命令时的默认授权方式。推荐默认模式：工作区内正常读写，敏感操作在对话中逐步询问。' })}
                    </p>
                    <div className="mt-3 grid gap-2.5 sm:grid-cols-3" role="radiogroup" data-testid="settings-permission-presets" aria-label={t('permissionModeTitle', { defaultValue: '权限模式' })}>
                      {PERMISSION_PRESETS.map((preset) => {
                        const activePreset = inferPermissionPreset(kun.approvalPolicy, kun.sandboxMode)
                        const selected = activePreset === preset.id
                        const Icon = preset.id === 'default' ? ShieldCheck : preset.id === 'full-access' ? Sparkles : Eye
                        const labelKey = preset.id === 'default'
                          ? 'permissionPresetDefault'
                          : preset.id === 'full-access'
                            ? 'permissionPresetFullAccess'
                            : 'permissionPresetReadOnly'
                        const descKey = `${labelKey}Desc`
                        const applyPreset = (id: PermissionPresetId): void => {
                          const spec = permissionPresetSpec(id)
                          updateKun({
                            approvalPolicy: spec.approvalPolicy,
                            sandboxMode: spec.sandboxMode
                          })
                          if (typeof window !== 'undefined') {
                            const allowAll = id === 'full-access'
                            try {
                              window.localStorage.setItem('railwise:session-auto-approve-pref', allowAll ? 'on' : 'off')
                            } catch { /* ignore */ }
                            window.dispatchEvent(new CustomEvent('railwise:global-auto-approve-changed', {
                              detail: { allowAll }
                            }))
                          }
                          const root = typeof form.workspaceRoot === 'string' ? form.workspaceRoot.trim() : ''
                          if (root && typeof window !== 'undefined' && typeof window.workwise?.getWorkspaceTrust === 'function' && typeof window.workwise?.setWorkspaceTrust === 'function') {
                            void window.workwise.getWorkspaceTrust(root).then((current) => {
                              if (current.level === spec.workspaceTrust) return
                              return window.workwise.setWorkspaceTrust({
                                workspaceRoot: root,
                                level: spec.workspaceTrust,
                                expectedRevision: current.revision,
                                confirmed: true,
                                idempotencyKey: crypto.randomUUID()
                              })
                            }).catch(() => undefined)
                          }
                        }
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            data-testid={`settings-permission-preset-${preset.id}`}
                            onClick={() => applyPreset(preset.id)}
                            className={`flex flex-col items-start rounded-xl border p-3.5 text-left transition ${
                              selected
                                ? 'border-accent bg-accent/[0.06] shadow-xs ring-1 ring-accent/20'
                                : 'border-ds-border-muted bg-ds-card hover:border-ds-border hover:bg-ds-hover/50'
                            }`}
                          >
                            <div className="flex w-full items-center justify-between gap-2">
                              <span className={`inline-flex h-7 w-7 items-center justify-center rounded-lg ${selected ? 'bg-accent/15 text-accent' : 'bg-ds-hover text-ds-muted'}`}>
                                <Icon className="h-4 w-4" strokeWidth={1.85} />
                              </span>
                              {selected ? <Check className="h-4 w-4 text-accent" strokeWidth={2.2} /> : null}
                            </div>
                            <div className="mt-2.5 text-[13.5px] font-semibold text-ds-ink">
                              {t(labelKey)}
                            </div>
                            <p className="mt-1 text-[12px] leading-[1.45] text-ds-muted">
                              {t(descKey)}
                            </p>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                  <div className="px-3 py-4">
                    <AdvancedSettingsDisclosure
                      title={t('permissionAdvancedTitle', { defaultValue: '高级权限参数' })}
                      description={t('permissionAdvancedDesc', { defaultValue: '按需微调底层审批策略与文件访问范围；常规使用直接选择上方模式即可。' })}
                    >
                      <div className="divide-y divide-ds-border-muted">
                        <SettingRow
                          title={t('approvalPolicy')}
                          description={t('approvalPolicyDesc')}
                          control={
                            <AccessibleSelect<ApprovalPolicy>
                              ariaLabel={t('approvalPolicy')}
                              testId="settings-select-approval-policy"
                              value={kun.approvalPolicy}
                              options={[
                                { value: 'auto', label: t('approvalAuto') },
                                { value: 'on-request', label: t('approvalOnRequest') },
                                { value: 'untrusted', label: t('approvalUntrusted') },
                                { value: 'suggest', label: t('approvalSuggest') },
                                { value: 'never', label: t('approvalNever') }
                              ]}
                              onChange={(approvalPolicy) => updateKun({ approvalPolicy })}
                            />
                          }
                        />
                        <SettingRow
                          title={t('sandboxMode')}
                          description={t('sandboxModeDesc')}
                          control={
                            <AccessibleSelect<SandboxMode>
                              ariaLabel={t('sandboxMode')}
                              testId="settings-select-sandbox-mode"
                              value={kun.sandboxMode}
                              options={[
                                { value: 'workspace-write', label: t('sandboxWorkspaceWrite') },
                                { value: 'read-only', label: t('sandboxReadOnly') },
                                { value: 'danger-full-access', label: t('sandboxFullAccess') },
                                { value: 'external-sandbox', label: t('sandboxExternal') }
                              ]}
                              onChange={(sandboxMode) => updateKun({ sandboxMode })}
                            />
                          }
                        />
                      </div>
                    </AdvancedSettingsDisclosure>
                  </div>
                  <PptMasterPythonEnvSetting />
                </SettingsCard>
              </div>
            </>
  )
}
