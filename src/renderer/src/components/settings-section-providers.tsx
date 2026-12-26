import { useEffect, useState, type ReactElement } from 'react'
import type {
  AppSettingsPatch,
  AppSettingsV1,
  ImageGenerationProtocol,
  ModelEndpointFormat,
  ModelProviderImageCapabilityV1,
  ModelProviderProfileV1,
  ModelProviderSettingsV1
} from '@shared/app-settings'
import {
  DEFAULT_IMAGE_GENERATION_PROTOCOL,
  DEFAULT_MODEL_PROVIDER_ID,
  MODEL_ENDPOINT_FORMATS,
  MODEL_PROVIDER_PRESETS,
  defaultModelProviderSettings,
  getModelProviderPreset,
  modelProviderPresetProfile,
  normalizeModelProviderId
} from '@shared/app-settings'
import { Check, Download, ExternalLink, Loader2, PlugZap, Plus, RefreshCw, Star, Trash2 } from 'lucide-react'
import {
  formatProviderConnectionMessage,
  getProviderConnectionTester,
  getProviderReferenceLinks,
  isLocalProviderWithoutKey,
  isProviderConfigured,
  type ProviderConnectionTestResult
} from '../lib/provider-connection'
import { SecretInput, SettingsCard, SettingRow } from './settings-controls'
import { AccessibleSelect } from './ui/AccessibleSelect'

const MODEL_ENDPOINT_FORMAT_LABEL_KEYS: Record<ModelEndpointFormat, string> = {
  chat_completions: 'modelEndpointChatCompletions',
  responses: 'modelEndpointResponses',
  messages: 'modelEndpointMessages'
}

const IMAGE_GENERATION_PROTOCOL_LABEL_KEYS: Record<ImageGenerationProtocol, string> = {
  'openai-images': 'imageGenProtocolOpenAi',
  'dashscope-image': 'imageGenProtocolDashScope',
  'gemini-image': 'imageGenProtocolGemini',
  'minimax-image': 'imageGenProtocolMiniMax'
}

export function modelProvidersSettingsPatch(input: {
  provider: ModelProviderSettingsV1
  providers: ModelProviderProfileV1[]
  kun?: Partial<AppSettingsV1['agents']['kun']>
}): AppSettingsPatch {
  const defaultProvider = input.providers.find((item) => item.id === DEFAULT_MODEL_PROVIDER_ID)
  return {
    provider: {
      apiKey: defaultProvider?.apiKey ?? input.provider.apiKey,
      baseUrl: defaultProvider?.baseUrl ?? input.provider.baseUrl,
      providers: input.providers
    },
    ...(input.kun ? { agents: { kun: input.kun } } : {})
  }
}

function mergeProviderModelIds(primary: readonly string[], secondary: readonly string[]): string[] {
  const ids = new Set<string>()
  for (const model of [...primary, ...secondary]) {
    const trimmed = model.trim()
    if (trimmed) ids.add(trimmed)
  }
  return [...ids]
}

function defaultImageCapability(baseUrl: string): ModelProviderImageCapabilityV1 {
  return {
    protocol: DEFAULT_IMAGE_GENERATION_PROTOCOL,
    baseUrl: baseUrl.trim(),
    models: []
  }
}

export function ProvidersSettingsSection({ ctx }: { ctx: Record<string, any> }): ReactElement {
  const {
    t,
    form,
    provider: providerFromContext,
    kun,
    update,
    showApiKey,
    setShowApiKey
  } = ctx
  const provider = providerFromContext ?? defaultModelProviderSettings()
  const modelProviders = provider.providers as ModelProviderProfileV1[]
  const currentDefaultProviderId = kun.providerId?.trim() || DEFAULT_MODEL_PROVIDER_ID
  const locale = typeof form?.locale === 'string' ? form.locale : 'zh'
  const [selectedProviderId, setSelectedProviderId] = useState<string>(
    currentDefaultProviderId || modelProviders[0]?.id || DEFAULT_MODEL_PROVIDER_ID
  )
  const [selectedModelProviderPresetId, setSelectedModelProviderPresetId] = useState<string>(
    ''
  )
  const selectedModelProviderPreset = getModelProviderPreset(selectedModelProviderPresetId)
  const activeProvider =
    modelProviders.find((item) => item.id === selectedProviderId) ??
    modelProviders[0]
  const canEditActiveProviderId = Boolean(activeProvider && activeProvider.id !== DEFAULT_MODEL_PROVIDER_ID)
  const activeProviderId = activeProvider?.id ?? ''
  const activeProviderModelsText = (activeProvider?.models ?? []).join('\n')
  const activeProviderImageModelsText = (activeProvider?.image?.models ?? []).join('\n')
  const activeProviderLinks = getProviderReferenceLinks(activeProvider?.id)
  const isActiveProviderDefault = Boolean(activeProvider && activeProvider.id === currentDefaultProviderId)
  const activeProviderConfigured = isProviderConfigured(activeProvider)
  const [providerIdDraft, setProviderIdDraft] = useState(activeProviderId)
  const [modelsDraft, setModelsDraft] = useState(activeProviderModelsText)
  const [imageModelsDraft, setImageModelsDraft] = useState(activeProviderImageModelsText)
  const [testingMode, setTestingMode] = useState<'test' | 'fetch' | null>(null)
  const [testState, setTestState] = useState<{
    ok: boolean
    message: string
    discoveredModels: string[]
  } | null>(null)

  useEffect(() => {
    setProviderIdDraft(activeProviderId)
    setModelsDraft(activeProviderModelsText)
    setImageModelsDraft(activeProviderImageModelsText)
  }, [activeProviderId, activeProviderModelsText, activeProviderImageModelsText])

  useEffect(() => {
    setTestState(null)
    setTestingMode(null)
  }, [activeProviderId])

  const updateModelProviders = (
    providers: ModelProviderProfileV1[],
    kunPatch?: Partial<AppSettingsV1['agents']['kun']>
  ): void => {
    update(modelProvidersSettingsPatch({
      provider,
      providers,
      kun: kunPatch
    }))
  }

  const updateModelProvider = (id: string, patch: Partial<ModelProviderProfileV1>): void => {
    updateModelProviders(modelProviders.map((item) => item.id === id ? { ...item, ...patch } : item))
  }

  const updateModelProviderImage = (id: string, patch: Partial<ModelProviderImageCapabilityV1>): void => {
    updateModelProviders(modelProviders.map((item) => item.id === id
      ? {
          ...item,
          image: {
            ...(item.image ?? defaultImageCapability(item.baseUrl)),
            ...patch
          }
        }
      : item))
  }

  const removeModelProviderImage = (id: string): void => {
    updateModelProviders(modelProviders.map((item) => {
      if (item.id !== id) return item
      const { image: _image, ...rest } = item
      void _image
      return rest
    }))
  }

  const updateModelProviderId = (id: string, value: string): void => {
    if (id === DEFAULT_MODEL_PROVIDER_ID) return
    const nextId = normalizeModelProviderId(value)
    if (!nextId || nextId === id) {
      setProviderIdDraft(id)
      return
    }
    if (modelProviders.some((item) => item.id === nextId && item.id !== id)) {
      setProviderIdDraft(id)
      return
    }
    setSelectedProviderId(nextId)
    setProviderIdDraft(nextId)
    const kunPatch: Partial<AppSettingsV1['agents']['kun']> = {}
    if (kun.providerId === id) kunPatch.providerId = nextId
    if (kun.imageGeneration?.providerId === id) {
      kunPatch.imageGeneration = { ...kun.imageGeneration, providerId: nextId }
    }
    updateModelProviders(
      modelProviders.map((item) => item.id === id ? { ...item, id: nextId } : item),
      Object.keys(kunPatch).length > 0 ? kunPatch : undefined
    )
  }

  const addModelProvider = (): void => {
    const baseId = 'custom-provider'
    let index = modelProviders.length + 1
    let id = `${baseId}-${index}`
    const used = new Set(modelProviders.map((item) => item.id))
    while (used.has(id)) {
      index += 1
      id = `${baseId}-${index}`
    }
    const nextProvider: ModelProviderProfileV1 = {
      id,
      name: t('modelProviderNewName', { index }),
      apiKey: '',
      baseUrl: 'https://api.example.com/v1',
      endpointFormat: 'chat_completions',
      models: []
    }
    setSelectedProviderId(id)
    updateModelProviders([...modelProviders, nextProvider])
  }

  const addPresetModelProvider = (): void => {
    if (!selectedModelProviderPreset) return
    const presetProvider = modelProviderPresetProfile(selectedModelProviderPreset)
    const existingProvider = modelProviders.find((item) => item.id === presetProvider.id)
    const nextProvider: ModelProviderProfileV1 = existingProvider
      ? {
          ...presetProvider,
          name: existingProvider.name.trim() || presetProvider.name,
          apiKey: existingProvider.apiKey,
          models: mergeProviderModelIds(presetProvider.models, existingProvider.models),
          image: presetProvider.image ?? existingProvider.image
        }
      : presetProvider
    const nextProviders = existingProvider
      ? modelProviders.map((item) => item.id === presetProvider.id ? nextProvider : item)
      : [...modelProviders, nextProvider]
    setSelectedProviderId(nextProvider.id)
    updateModelProviders(nextProviders)
  }

  const setDefaultModelProvider = (target: ModelProviderProfileV1): void => {
    const nextModel = target.models.includes(kun.model)
      ? kun.model
      : target.models[0] ?? kun.model
    updateModelProviders(modelProviders, {
      providerId: target.id,
      ...(nextModel ? { model: nextModel } : {})
    })
  }

  const removeModelProvider = (id: string): void => {
    if (id === DEFAULT_MODEL_PROVIDER_ID) return
    const nextProviders = modelProviders.filter((item) => item.id !== id)
    setSelectedProviderId(DEFAULT_MODEL_PROVIDER_ID)
    const kunPatch: Partial<AppSettingsV1['agents']['kun']> = {}
    if (kun.providerId === id) kunPatch.providerId = DEFAULT_MODEL_PROVIDER_ID
    if (kun.imageGeneration?.providerId === id) {
      kunPatch.imageGeneration = { ...kun.imageGeneration, providerId: '' }
    }
    updateModelProviders(
      nextProviders,
      Object.keys(kunPatch).length > 0 ? kunPatch : undefined
    )
  }

  const openExternalLink = (url: string | undefined): void => {
    if (!url || typeof window === 'undefined' || typeof window.workwise?.openExternal !== 'function') return
    void window.workwise.openExternal(url).catch(() => undefined)
  }

  const importDiscoveredModels = (targetId: string, discovered: readonly string[]): void => {
    const current = modelProviders.find((item) => item.id === targetId)
    if (!current || discovered.length === 0) return
    const merged = mergeProviderModelIds(current.models, discovered)
    setModelsDraft(merged.join('\n'))
    updateModelProvider(targetId, { models: merged })
  }

  const runConnectionTest = async (mode: 'test' | 'fetch'): Promise<void> => {
    if (!activeProvider) return
    const baseUrl = activeProvider.baseUrl.trim()
    const apiKey = activeProvider.apiKey.trim()
    if (!baseUrl) {
      setTestState({
        ok: false,
        message: locale === 'en' ? 'Base URL is required before testing.' : '请先填写 Base URL 再测试连接。',
        discoveredModels: []
      })
      return
    }
    if (!apiKey && !isLocalProviderWithoutKey(activeProvider)) {
      setTestState({
        ok: false,
        message: locale === 'en' ? 'API key is required before testing.' : '请先填写 API Key 再测试连接。',
        discoveredModels: []
      })
      return
    }
    const tester = getProviderConnectionTester()
    if (!tester) {
      setTestState({
        ok: false,
        message: locale === 'en'
          ? 'Connection test is unavailable in this environment.'
          : '当前环境暂不支持连接检测。',
        discoveredModels: []
      })
      return
    }
    setTestingMode(mode)
    setTestState(null)
    try {
      const result: ProviderConnectionTestResult = await tester({
        baseUrl,
        apiKey: apiKey || undefined,
        model: activeProvider.models[0],
        apiFormat: activeProvider.endpointFormat,
        timeoutMs: 12_000
      })
      const discoveredModels = Array.isArray(result.models)
        ? result.models.map((item) => item.trim()).filter(Boolean)
        : []
      if (result.ok && mode === 'fetch' && discoveredModels.length > 0) {
        importDiscoveredModels(activeProvider.id, discoveredModels)
      }
      setTestState({
        ok: result.ok,
        message: formatProviderConnectionMessage(result, locale),
        discoveredModels
      })
    } catch (error) {
      setTestState({
        ok: false,
        message: error instanceof Error ? error.message : String(error),
        discoveredModels: []
      })
    } finally {
      setTestingMode(null)
    }
  }

  const unimportedDiscoveredCount = activeProvider && testState?.discoveredModels.length
    ? testState.discoveredModels.filter((id) => !activeProvider.models.includes(id)).length
    : 0

  return (
    <SettingsCard title={t('providers')}>
      <SettingRow
        title={t('modelProviderPreset')}
        description={t('modelProviderPresetDesc')}
        control={
          <div className="grid w-full min-w-0 gap-2 md:max-w-md">
            <AccessibleSelect
              ariaLabel={t('modelProviderPreset')}
              testId="settings-select-provider-preset"
              value={selectedModelProviderPresetId}
              options={[
                { value: '', label: t('modelProviderPresetPlaceholder') },
                ...MODEL_PROVIDER_PRESETS.map((preset) => ({ value: preset.id, label: preset.name }))
              ]}
              onChange={(nextId) => setSelectedModelProviderPresetId(nextId)}
            />
            <button
              type="button"
              disabled={!selectedModelProviderPreset}
              onClick={addPresetModelProvider}
              className="inline-flex h-9 w-fit shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[12.5px] font-medium text-ds-muted shadow-sm transition hover:bg-ds-hover hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-ds-card disabled:hover:text-ds-muted"
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={1.9} />
              {t('modelProviderAddPreset')}
            </button>
          </div>
        }
      />
      <SettingRow
        title={t('providers')}
        description={t('providersDesc')}
        wideControl
        control={
          <div className="grid gap-4 lg:grid-cols-[248px_minmax(0,1fr)]">
            <div className="space-y-2">
              <div
                role="listbox"
                aria-label={t('providers')}
                className="grid gap-1.5"
              >
                {modelProviders.map((item) => {
                  const selected = item.id === activeProvider?.id
                  const isDefault = item.id === currentDefaultProviderId
                  const configured = isProviderConfigured(item)
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => setSelectedProviderId(item.id)}
                      className={`flex w-full min-w-0 flex-col gap-1 rounded-xl border px-3 py-2.5 text-left transition ${
                        selected
                          ? 'border-accent/45 bg-accent/8 text-ds-ink shadow-sm'
                          : 'border-ds-border-muted bg-ds-card text-ds-muted hover:border-ds-border hover:bg-ds-hover hover:text-ds-ink'
                      }`}
                    >
                      <div className="flex min-w-0 items-center justify-between gap-2">
                        <span className="truncate text-[13px] font-semibold text-ds-ink">
                          {item.name}
                        </span>
                        {isDefault ? (
                          <span className="shrink-0 whitespace-nowrap rounded-full bg-accent/12 px-2 py-0.5 text-[10.5px] font-semibold text-accent">
                            {t('modelProviderCurrentDefault')}
                          </span>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-1.5 text-[11.5px]">
                        <span
                          aria-hidden="true"
                          className={`h-2 w-2 shrink-0 rounded-full ${
                            configured ? 'bg-emerald-500' : 'bg-ds-faint/45'
                          }`}
                        />
                        <span className={configured ? 'text-emerald-700 dark:text-emerald-300' : 'text-ds-faint'}>
                          {configured ? t('modelProviderStatusConfigured') : t('modelProviderStatusMissingKey')}
                        </span>
                      </div>
                    </button>
                  )
                })}
              </div>
              <button
                type="button"
                onClick={addModelProvider}
                className="inline-flex h-9 w-full shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-dashed border-ds-border bg-ds-card px-3 text-[12.5px] font-medium text-ds-muted transition hover:border-accent/40 hover:bg-ds-hover hover:text-ds-ink"
              >
                <Plus className="h-3.5 w-3.5" strokeWidth={1.9} />
                {t('modelProviderAdd')}
              </button>
            </div>
            {activeProvider ? (
              <div className="grid gap-3 rounded-xl border border-ds-border-muted bg-ds-subtle p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ds-border-muted pb-2.5">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="truncate text-[13.5px] font-semibold text-ds-ink">
                      {activeProvider.name}
                    </span>
                    <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                      activeProviderConfigured
                        ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                        : 'bg-ds-card text-ds-faint'
                    }`}>
                      <span
                        aria-hidden="true"
                        className={`h-1.5 w-1.5 rounded-full ${activeProviderConfigured ? 'bg-emerald-500' : 'bg-ds-faint/55'}`}
                      />
                      {activeProviderConfigured ? t('modelProviderStatusConfigured') : t('modelProviderStatusMissingKey')}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {activeProviderLinks.apiKeyUrl ? (
                      <button
                        type="button"
                        onClick={() => openExternalLink(activeProviderLinks.apiKeyUrl)}
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-ds-border bg-ds-card px-2 text-[11.5px] font-medium text-accent transition hover:bg-ds-hover"
                      >
                        {t('modelProviderGetApiKey')}
                        <ExternalLink className="h-3 w-3" strokeWidth={1.9} />
                      </button>
                    ) : null}
                    {activeProviderLinks.docsUrl ? (
                      <button
                        type="button"
                        onClick={() => openExternalLink(activeProviderLinks.docsUrl)}
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-ds-border bg-ds-card px-2 text-[11.5px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
                      >
                        {t('modelProviderDocs')}
                        <ExternalLink className="h-3 w-3" strokeWidth={1.9} />
                      </button>
                    ) : null}
                    {isActiveProviderDefault ? (
                      <span className="inline-flex h-7 items-center gap-1 rounded-md bg-accent/12 px-2.5 text-[11.5px] font-semibold text-accent">
                        <Check className="h-3.5 w-3.5" strokeWidth={2} />
                        {t('modelProviderCurrentDefault')}
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setDefaultModelProvider(activeProvider)}
                        className="inline-flex h-7 items-center gap-1.5 rounded-md border border-accent/35 bg-accent/8 px-2.5 text-[11.5px] font-semibold text-accent transition hover:bg-accent/15"
                      >
                        <Star className="h-3.5 w-3.5" strokeWidth={1.9} />
                        {t('modelProviderSetDefault')}
                      </button>
                    )}
                  </div>
                </div>
                <div className="grid gap-3 md:grid-cols-2">
                  <label className="grid gap-1.5 text-[12px] font-semibold text-ds-muted">
                    {t('modelProviderName')}
                    <input
                      className="h-9 w-full min-w-0 rounded-lg border border-ds-border bg-ds-card px-3 text-[13px] font-normal text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                      value={activeProvider.name}
                      onChange={(e) => updateModelProvider(activeProvider.id, { name: e.target.value })}
                    />
                  </label>
                  <label className="grid gap-1.5 text-[12px] font-semibold text-ds-muted">
                    {t('modelProviderId')}
                    <input
                      className={`h-9 w-full min-w-0 rounded-lg border border-ds-border bg-ds-card px-3 font-mono text-[13px] font-normal shadow-sm ${
                        canEditActiveProviderId
                          ? 'text-ds-ink focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30'
                          : 'text-ds-faint'
                      }`}
                      value={providerIdDraft}
                      readOnly={!canEditActiveProviderId}
                      spellCheck={false}
                      onChange={(e) => setProviderIdDraft(e.target.value)}
                      onBlur={() => updateModelProviderId(activeProvider.id, providerIdDraft)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') updateModelProviderId(activeProvider.id, providerIdDraft)
                      }}
                    />
                  </label>
                </div>
                <label className="grid gap-1.5 text-[12px] font-semibold text-ds-muted">
                  {t('modelProviderApiKey')}
                  <SecretInput
                    ariaLabel={t('modelProviderApiKey')}
                    value={activeProvider.apiKey}
                    onChange={(value) => updateModelProvider(activeProvider.id, { apiKey: value })}
                    visible={showApiKey}
                    onToggleVisibility={() => setShowApiKey((value: boolean) => !value)}
                    placeholder={isLocalProviderWithoutKey(activeProvider) ? t('modelProviderLocalKeyOptional') : t('kunApiKeyPlaceholder')}
                    autoComplete="off"
                    showLabel={t('showSecret')}
                    hideLabel={t('hideSecret')}
                  />
                </label>
                <label className="grid gap-1.5 text-[12px] font-semibold text-ds-muted">
                  {t('modelProviderBaseUrl')}
                  <input
                    className="h-9 w-full min-w-0 rounded-lg border border-ds-border bg-ds-card px-3 text-[13px] font-normal text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                    value={activeProvider.baseUrl}
                    placeholder={t('baseUrlPlaceholder')}
                    onChange={(e) => updateModelProvider(activeProvider.id, { baseUrl: e.target.value })}
                  />
                </label>
                <div className="grid gap-1.5 text-[12px] font-semibold text-ds-muted">
                  <span>{t('modelProviderEndpointFormat')}</span>
                  <AccessibleSelect<ModelEndpointFormat>
                    ariaLabel={t('modelProviderEndpointFormat')}
                    testId="settings-select-provider-endpoint-format"
                    value={activeProvider.endpointFormat}
                    options={MODEL_ENDPOINT_FORMATS.map((format) => ({
                      value: format,
                      label: t(MODEL_ENDPOINT_FORMAT_LABEL_KEYS[format])
                    }))}
                    onChange={(endpointFormat) => updateModelProvider(activeProvider.id, { endpointFormat })}
                  />
                </div>
                <div className="grid gap-2 rounded-xl border border-ds-border-muted bg-ds-card p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={testingMode !== null}
                      onClick={() => void runConnectionTest('test')}
                      className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[12.5px] font-medium text-ds-ink shadow-sm transition hover:bg-ds-hover disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {testingMode === 'test' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.9} />
                      ) : (
                        <PlugZap className="h-3.5 w-3.5" strokeWidth={1.9} />
                      )}
                      {testingMode === 'test' ? t('modelProviderTesting') : t('modelProviderTestConnection')}
                    </button>
                    <button
                      type="button"
                      disabled={testingMode !== null}
                      onClick={() => void runConnectionTest('fetch')}
                      className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[12.5px] font-medium text-ds-muted shadow-sm transition hover:bg-ds-hover hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {testingMode === 'fetch' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.9} />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.9} />
                      )}
                      {t('modelProviderFetchModels')}
                    </button>
                    {testState?.ok && unimportedDiscoveredCount > 0 ? (
                      <button
                        type="button"
                        onClick={() => importDiscoveredModels(activeProvider.id, testState.discoveredModels)}
                        className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 text-[12px] font-semibold text-emerald-700 transition hover:bg-emerald-500/18 dark:text-emerald-300"
                      >
                        <Download className="h-3.5 w-3.5" strokeWidth={1.9} />
                        {t('modelProviderImportModels', { count: unimportedDiscoveredCount })}
                      </button>
                    ) : null}
                  </div>
                  {testState ? (
                    <p
                      role="status"
                      className={`text-[12px] leading-5 ${
                        testState.ok
                          ? 'text-emerald-700 dark:text-emerald-300'
                          : 'text-rose-600 dark:text-rose-300'
                      }`}
                    >
                      {testState.message}
                    </p>
                  ) : null}
                </div>
                <label className="grid gap-1.5 text-[12px] font-semibold text-ds-muted">
                  {t('modelProviderModels')}
                  <textarea
                    className="min-h-24 w-full min-w-0 resize-y rounded-lg border border-ds-border bg-ds-card px-3 py-2 font-mono text-[12.5px] font-normal text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                    value={modelsDraft}
                    placeholder="deepseek-flash"
                    onChange={(e) => setModelsDraft(e.target.value)}
                    onBlur={() => updateModelProvider(activeProvider.id, {
                      models: modelsDraft.split('\n').map((item) => item.trim()).filter(Boolean)
                    })}
                  />
                </label>
                <div className="grid gap-3 rounded-xl border border-ds-border-muted bg-ds-card p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-[12px] font-semibold text-ds-muted">{t('modelProviderImageCapability')}</div>
                      <div className="mt-1 text-[12px] leading-5 text-ds-faint">{t('modelProviderImageCapabilityDesc')}</div>
                    </div>
                    {activeProvider.image ? (
                      <button
                        type="button"
                        onClick={() => removeModelProviderImage(activeProvider.id)}
                        className="inline-flex h-8 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[12px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
                      >
                        {t('modelProviderImageDisable')}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => updateModelProvider(activeProvider.id, {
                          image: defaultImageCapability(activeProvider.baseUrl)
                        })}
                        className="inline-flex h-8 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[12px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
                      >
                        <Plus className="h-3.5 w-3.5" strokeWidth={1.9} />
                        {t('modelProviderImageEnable')}
                      </button>
                    )}
                  </div>
                  {activeProvider.image ? (
                    <div className="grid gap-3 md:grid-cols-2">
                      <div className="grid gap-1.5 text-[12px] font-semibold text-ds-muted">
                        <span>{t('imageGenProtocol')}</span>
                        <AccessibleSelect<ImageGenerationProtocol>
                          ariaLabel={t('imageGenProtocol')}
                          testId="settings-select-provider-image-protocol"
                          value={activeProvider.image.protocol}
                          options={Object.entries(IMAGE_GENERATION_PROTOCOL_LABEL_KEYS).map(([protocol, key]) => ({
                            value: protocol as ImageGenerationProtocol,
                            label: t(key)
                          }))}
                          onChange={(protocol) => updateModelProviderImage(activeProvider.id, { protocol })}
                        />
                      </div>
                      <label className="grid gap-1.5 text-[12px] font-semibold text-ds-muted">
                        {t('imageGenBaseUrl')}
                        <input
                          className="h-9 w-full min-w-0 rounded-lg border border-ds-border bg-ds-card px-3 text-[13px] font-normal text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                          value={activeProvider.image.baseUrl}
                          placeholder={t('imageGenBaseUrlPlaceholder')}
                          onChange={(e) => updateModelProviderImage(activeProvider.id, { baseUrl: e.target.value })}
                        />
                      </label>
                      <label className="grid gap-1.5 text-[12px] font-semibold text-ds-muted md:col-span-2">
                        {t('imageGenModel')}
                        <textarea
                          className="min-h-20 w-full min-w-0 resize-y rounded-lg border border-ds-border bg-ds-card px-3 py-2 font-mono text-[12.5px] font-normal text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                          value={imageModelsDraft}
                          placeholder="image-01"
                          onChange={(e) => setImageModelsDraft(e.target.value)}
                          onBlur={() => updateModelProviderImage(activeProvider.id, {
                            models: imageModelsDraft.split('\n').map((item) => item.trim()).filter(Boolean)
                          })}
                        />
                      </label>
                    </div>
                  ) : null}
                </div>
                {activeProvider.id !== DEFAULT_MODEL_PROVIDER_ID ? (
                  <button
                    type="button"
                    onClick={() => removeModelProvider(activeProvider.id)}
                    className="inline-flex h-9 w-fit shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border border-red-200/70 bg-red-50 px-3 text-[12.5px] font-medium text-red-700 transition hover:bg-red-100 dark:border-red-900/70 dark:bg-red-950/25 dark:text-red-200 dark:hover:bg-red-950/40"
                  >
                    <Trash2 className="h-3.5 w-3.5" strokeWidth={1.9} />
                    {t('modelProviderRemove')}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        }
      />
    </SettingsCard>
  )
}
