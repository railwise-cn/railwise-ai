import { useEffect, useState, type ReactElement } from 'react'
import {
  DEFAULT_WRITE_INLINE_COMPLETION_MAX_TOKENS,
  DEFAULT_WRITE_INLINE_COMPLETION_MODEL,
  DEFAULT_WRITE_INLINE_LONG_COMPLETION_MAX_TOKENS,
  DEFAULT_MODEL_PROVIDER_ID,
  WRITE_INLINE_COMPLETION_MODEL_IDS,
  defaultModelProviderSettings,
  isOfficialDeepSeekBaseUrl,
  resolveWriteInlineCompletionProviderId
} from '@shared/app-settings'
import { isVisibleComposerModelId } from '@shared/default-composer-models'
import type { WriteKnowledgeBaseStatus } from '@shared/workwise-api'
import { ExternalLink, PencilLine, RefreshCw } from 'lucide-react'
import {
  SettingsCard,
  SettingRow,
  Toggle
} from './settings-controls'
import { AccessibleSelect } from './ui/AccessibleSelect'

export function WriteSettingsSection({ ctx }: { ctx: Record<string, any> }): ReactElement {
  const {
    t,
    form,
    provider,
    update,
    pickWriteWorkspace,
    resetWriteWorkspaceToDefault,
    writeWorkspacePickerError,
    writeInlineModelInherited,
    effectiveWriteInlineModel,
    setWriteDebugModalOpen,
    loadWriteDebugEntries
  } = ctx
  const providerSettings = provider ?? defaultModelProviderSettings()
  const effectiveWriteProviderId = resolveWriteInlineCompletionProviderId(form)
  const effectiveWriteProvider =
    providerSettings.providers.find((item: { id: string }) => item.id === effectiveWriteProviderId) ??
    providerSettings.providers.find((item: { id: string }) => item.id === DEFAULT_MODEL_PROVIDER_ID) ??
    providerSettings.providers[0]
  const writeInlineProviderInherited = form.write.inlineCompletion.inheritProvider !== false
  const writeInlineProviderModels = effectiveWriteProvider?.models ?? []
  const isDeepSeekWriteProvider =
    effectiveWriteProvider?.id === DEFAULT_MODEL_PROVIDER_ID ||
    isOfficialDeepSeekBaseUrl(effectiveWriteProvider?.baseUrl ?? '')
  const [knowledgeStatus, setKnowledgeStatus] = useState<WriteKnowledgeBaseStatus | null>(null)
  const [knowledgeRefreshing, setKnowledgeRefreshing] = useState(false)

  useEffect(() => {
    if (typeof window.workwise?.getWriteKnowledgeBaseStatus !== 'function') return
    void window.workwise.getWriteKnowledgeBaseStatus().then(setKnowledgeStatus).catch(() => undefined)
  }, [form.write.knowledgeBase.enabled])

  const refreshKnowledgeBase = async (): Promise<void> => {
    if (typeof window.workwise?.refreshWriteKnowledgeBase !== 'function') return
    setKnowledgeRefreshing(true)
    try {
      setKnowledgeStatus(await window.workwise.refreshWriteKnowledgeBase())
    } finally {
      setKnowledgeRefreshing(false)
    }
  }

  return (
            <>
              <SettingsCard title={t('sectionWrite')}>
                <SettingRow
                  title={t('writeWorkspaceRoot')}
                  description={t('writeWorkspaceRootDesc')}
                  control={
                    <div className="w-full min-w-0 md:max-w-xl">
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          aria-label={t('writeWorkspaceRoot')}
                          data-testid="settings-input-write-workspace-root"
                          className="h-9 min-w-[180px] flex-1 rounded-lg border border-ds-border bg-ds-card px-3 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                          value={form.write.defaultWorkspaceRoot}
                          onChange={(e) =>
                            update({
                              write: {
                                defaultWorkspaceRoot: e.target.value,
                                activeWorkspaceRoot: e.target.value,
                                workspaces: [e.target.value, ...form.write.workspaces]
                              }
                            })
                          }
                          placeholder={t('writeWorkspaceRootPlaceholder')}
                        />
                        <button
                          type="button"
                          onClick={resetWriteWorkspaceToDefault}
                          className="h-9 shrink-0 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[13px] font-medium text-ds-ink shadow-sm transition hover:bg-ds-hover"
                        >
                          {t('restoreWorkspaceDefault')}
                        </button>
                        <button
                          type="button"
                          onClick={() => void pickWriteWorkspace()}
                          className="h-9 shrink-0 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[13px] font-medium text-ds-ink shadow-sm transition hover:bg-ds-hover"
                        >
                          {t('browse')}
                        </button>
                      </div>
                      {writeWorkspacePickerError ? (
                        <p className="mt-2 text-[13px] leading-5 text-amber-700 dark:text-amber-300">
                          {writeWorkspacePickerError}
                        </p>
                      ) : null}
                    </div>
                  }
                />
                <SettingRow
                  title={t('writeInlineCompletionProvider')}
                  description={t('writeInlineCompletionProviderDesc')}
                  control={
                    <div className="w-full min-w-0 md:max-w-md">
                      <AccessibleSelect
                        ariaLabel={t('writeInlineCompletionProvider')}
                        testId="settings-select-write-inline-provider"
                        value={writeInlineProviderInherited ? '' : form.write.inlineCompletion.providerId}
                        options={[
                          {
                            value: '',
                            label: t('writeInlineCompletionProviderInherit', {
                              value: effectiveWriteProvider?.name ?? t('modelProviderDefault')
                            })
                          },
                          ...providerSettings.providers.map((item: { id: string; name: string }) => ({
                            value: item.id,
                            label: item.name
                          }))
                        ]}
                        onChange={(providerId) => {
                          const nextProviderId = providerId || (form.agents?.kun?.providerId?.trim() || DEFAULT_MODEL_PROVIDER_ID)
                          const nextProvider = providerSettings.providers.find((item: { id: string }) => item.id === nextProviderId)
                          const nextIsDeepSeek =
                            nextProvider?.id === DEFAULT_MODEL_PROVIDER_ID ||
                            isOfficialDeepSeekBaseUrl(nextProvider?.baseUrl ?? '')
                          const nextModels: string[] = nextProvider?.models ?? []
                          const currentModel = form.write.inlineCompletion.model?.trim() ?? ''
                          const incompatibleDeepSeekModel =
                            !nextIsDeepSeek &&
                            Boolean(currentModel) &&
                            (currentModel.toLowerCase().startsWith('deepseek') ||
                              (WRITE_INLINE_COMPLETION_MODEL_IDS as readonly string[]).includes(currentModel)) &&
                            !nextModels.includes(currentModel)
                          update({
                            write: {
                              inlineCompletion: {
                                inheritProvider: !providerId,
                                providerId,
                                ...(incompatibleDeepSeekModel
                                  ? {
                                      inheritModel: true,
                                      model: nextModels[0] ?? ''
                                    }
                                  : {})
                              }
                            }
                          })
                        }}
                      />
                      <p className="mt-2 text-[12px] text-ds-muted">
                        {writeInlineProviderInherited
                          ? t('writeInlineCompletionProviderInherited', {
                            value: effectiveWriteProvider?.name ?? effectiveWriteProviderId
                          })
                          : t('writeInlineCompletionProviderOverride', {
                            value: effectiveWriteProvider?.name ?? effectiveWriteProviderId
                          })}
                      </p>
                    </div>
                  }
                />
              </SettingsCard>

              <SettingsCard title={t('writeKnowledgeBaseTitle')} className="mt-5">
                <SettingRow
                  title={t('writeKnowledgeBaseEnabled')}
                  description={t('writeKnowledgeBaseEnabledDesc')}
                  control={
                    <Toggle
                      ariaLabel={t('writeKnowledgeBaseEnabled')}
                      testId="settings-toggle-write-kb-enabled"
                      checked={form.write.knowledgeBase.enabled}
                      onChange={(enabled) => update({ write: { knowledgeBase: { enabled } } })}
                    />
                  }
                />
                <SettingRow
                  title={t('writeKnowledgeBaseMode')}
                  description={t('writeKnowledgeBaseModeDesc')}
                  control={
                    <span className="inline-flex shrink-0 whitespace-nowrap rounded-lg bg-emerald-500/10 px-3 py-1.5 text-[12px] font-semibold text-emerald-700 dark:text-emerald-300">
                      {t('writeKnowledgeBaseHybrid')}
                    </span>
                  }
                />
                <SettingRow
                  title={t('writeKnowledgeBaseSource')}
                  description={t('writeKnowledgeBaseSourceDesc')}
                  control={
                    <div className="flex flex-col items-end gap-2">
                      <div className="flex flex-wrap justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => void refreshKnowledgeBase()}
                          disabled={knowledgeRefreshing || !form.write.knowledgeBase.enabled}
                          className="inline-flex h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[13px] font-medium text-ds-ink shadow-sm transition hover:bg-ds-hover disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <RefreshCw className={`h-4 w-4 ${knowledgeRefreshing ? 'animate-spin' : ''}`} strokeWidth={1.75} />
                          {t('writeKnowledgeBaseRefresh')}
                        </button>
                        <button
                          type="button"
                          onClick={() => void window.workwise.openExternal(form.write.knowledgeBase.publicBaseUrl)}
                          className="inline-flex h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[13px] font-medium text-ds-ink shadow-sm transition hover:bg-ds-hover"
                        >
                          <ExternalLink className="h-4 w-4" strokeWidth={1.75} />
                          kb.railwise.cn
                        </button>
                      </div>
                      <span className="text-right text-[12px] text-ds-muted">
                        {knowledgeStatus
                          ? t(`writeKnowledgeBaseStatus_${knowledgeStatus.state}`, {
                              time: knowledgeStatus.lastUpdated
                                ? new Date(knowledgeStatus.lastUpdated).toLocaleString()
                                : t('writeKnowledgeBaseNever')
                            })
                          : t('writeKnowledgeBaseChecking')}
                      </span>
                    </div>
                  }
                />
                <div className="px-3 py-3 text-[12.5px] leading-5 text-ds-muted">
                  {t('writeKnowledgeBasePrivacy')}
                </div>
              </SettingsCard>

              <SettingsCard title={t('writeInlineCompletion')} className="mt-5">
                <SettingRow
                  title={t('writeInlineCompletionEnabled')}
                  description={t('writeInlineCompletionEnabledDesc')}
                  control={
                    <Toggle
                      ariaLabel={t('writeInlineCompletionEnabled')}
                      testId="settings-toggle-write-inline-enabled"
                      checked={form.write.inlineCompletion.enabled}
                      onChange={(enabled) => update({ write: { inlineCompletion: { enabled } } })}
                    />
                  }
                />
                <SettingRow
                  title={t('writeInlineCompletionRetrieval')}
                  description={t('writeInlineCompletionRetrievalDesc')}
                  control={
                    <Toggle
                      ariaLabel={t('writeInlineCompletionRetrieval')}
                      testId="settings-toggle-write-inline-retrieval"
                      checked={form.write.inlineCompletion.retrievalEnabled}
                      onChange={(retrievalEnabled) => update({ write: { inlineCompletion: { retrievalEnabled } } })}
                    />
                  }
                />
                <SettingRow
                  title={t('writeInlineCompletionModel')}
                  description={t('writeInlineCompletionModelDesc')}
                  control={
                    <div className="w-full min-w-0 md:max-w-md">
                      <input
                        aria-label={t('writeInlineCompletionModel')}
                        list="write-inline-completion-model-options"
                        className="h-9 w-full min-w-0 rounded-lg border border-ds-border bg-ds-card px-3 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                        value={writeInlineModelInherited ? '' : form.write.inlineCompletion.model}
                        placeholder={t('writeInlineCompletionModelPlaceholder')}
                        onChange={(e) => {
                          const value = e.target.value.trim()
                          update({
                            write: {
                              inlineCompletion: {
                                inheritModel: !value,
                                model: value || (isDeepSeekWriteProvider
                                  ? DEFAULT_WRITE_INLINE_COMPLETION_MODEL
                                  : (writeInlineProviderModels[0] ?? ''))
                              }
                            }
                          })
                        }}
                      />
                      <datalist id="write-inline-completion-model-options">
                        {[...new Set([
                          ...writeInlineProviderModels.filter((model: string) => !isDeepSeekWriteProvider || isVisibleComposerModelId(model)),
                          ...(isDeepSeekWriteProvider
                            ? WRITE_INLINE_COMPLETION_MODEL_IDS.filter(isVisibleComposerModelId)
                            : [])
                        ])]
                          .map((model) => (
                          <option
                            key={model}
                            value={model}
                            label={
                              isDeepSeekWriteProvider && model === DEFAULT_WRITE_INLINE_COMPLETION_MODEL
                                ? t('writeInlineCompletionModelFlash')
                                : model
                            }
                          />
                          ))}
                      </datalist>
                      <p className="mt-2 text-[12px] text-ds-muted">
                        {writeInlineModelInherited
                          ? t('writeInlineCompletionModelInherited', { value: effectiveWriteInlineModel })
                          : t('writeInlineCompletionModelOverride', { value: effectiveWriteInlineModel })}
                      </p>
                    </div>
                  }
                />
                <SettingRow
                  title={t('writeInlineCompletionDebounce')}
                  description={t('writeInlineCompletionDebounceDesc')}
                  control={
                    <AccessibleSelect
                      ariaLabel={t('writeInlineCompletionDebounce')}
                      testId="settings-select-write-inline-debounce"
                      value={String(form.write.inlineCompletion.debounceMs)}
                      options={[
                        { value: '300', label: t('writeInlineCompletionDelayFast') },
                        { value: '650', label: t('writeInlineCompletionDelayBalanced') },
                        { value: '1000', label: t('writeInlineCompletionDelayCalm') },
                        { value: '1500', label: t('writeInlineCompletionDelaySlow') }
                      ]}
                      onChange={(value) => update({
                        write: { inlineCompletion: { debounceMs: Number(value) } }
                      })}
                    />
                  }
                />
                <SettingRow
                  title={t('writeInlineCompletionThreshold')}
                  description={t('writeInlineCompletionThresholdDesc')}
                  control={
                    <AccessibleSelect
                      ariaLabel={t('writeInlineCompletionThreshold')}
                      testId="settings-select-write-inline-threshold"
                      value={String(form.write.inlineCompletion.minAcceptScore)}
                      options={[
                        { value: '0.38', label: t('writeInlineCompletionThresholdCreative') },
                        { value: '0.52', label: t('writeInlineCompletionThresholdBalanced') },
                        { value: '0.68', label: t('writeInlineCompletionThresholdStrict') },
                        { value: '0.82', label: t('writeInlineCompletionThresholdVeryStrict') }
                      ]}
                      onChange={(value) => update({
                        write: { inlineCompletion: { minAcceptScore: Number(value) } }
                      })}
                    />
                  }
                />
                <SettingRow
                  title={t('writeInlineCompletionMaxTokens')}
                  description={t('writeInlineCompletionMaxTokensDesc')}
                  control={
                    <input
                      aria-label={t('writeInlineCompletionMaxTokens')}
                      type="number"
                      min={16}
                      max={512}
                      step={8}
                      className="h-9 w-32 rounded-lg border border-ds-border bg-ds-card px-3 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                      value={form.write.inlineCompletion.maxTokens}
                      placeholder={String(DEFAULT_WRITE_INLINE_COMPLETION_MAX_TOKENS)}
                      onChange={(e) => update({
                        write: { inlineCompletion: { maxTokens: Number(e.target.value) } }
                      })}
                    />
                  }
                />
                <SettingRow
                  title={t('writeInlineLongCompletion')}
                  description={t('writeInlineLongCompletionDesc')}
                  control={
                    <Toggle
                      ariaLabel={t('writeInlineLongCompletion')}
                      testId="settings-toggle-write-long-completion"
                      checked={form.write.inlineCompletion.longCompletionEnabled}
                      onChange={(longCompletionEnabled) => update({
                        write: { inlineCompletion: { longCompletionEnabled } }
                      })}
                    />
                  }
                />
                <SettingRow
                  title={t('writeInlineLongCompletionMaxTokens')}
                  description={t('writeInlineLongCompletionMaxTokensDesc')}
                  control={
                    <input
                      aria-label={t('writeInlineLongCompletionMaxTokens')}
                      type="number"
                      min={64}
                      max={1024}
                      step={16}
                      className="h-9 w-32 rounded-lg border border-ds-border bg-ds-card px-3 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                      value={form.write.inlineCompletion.longMaxTokens}
                      placeholder={String(DEFAULT_WRITE_INLINE_LONG_COMPLETION_MAX_TOKENS)}
                      onChange={(e) => update({
                        write: { inlineCompletion: { longMaxTokens: Number(e.target.value) } }
                      })}
                    />
                  }
                />
                <div className="px-3 py-3 text-[12.5px] leading-5 text-ds-muted">
                  {t('writeInlineCompletionApiNote')}
                </div>
              </SettingsCard>

              <SettingsCard title={t('writeDebugLogTitle')} className="mt-5">
                <SettingRow
                  title={t('writeDebugLogOpen')}
                  description={t('writeDebugLogDesc')}
                  control={
                    <button
                      type="button"
                      onClick={() => {
                        setWriteDebugModalOpen(true)
                        void loadWriteDebugEntries()
                      }}
                      className="inline-flex h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[13px] font-medium text-ds-ink shadow-sm transition hover:bg-ds-hover"
                    >
                      <PencilLine className="h-4 w-4" strokeWidth={1.75} />
                      {t('writeDebugLogOpenButton')}
                    </button>
                  }
                />
              </SettingsCard>
            </>
  )
}
