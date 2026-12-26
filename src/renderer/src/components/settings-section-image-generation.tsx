import { useEffect, useState, type ReactElement } from 'react'
import { ChevronDown, ChevronUp, ExternalLink, Sparkles } from 'lucide-react'
import {
  BUILT_IN_IMAGE_GENERATION_PRESET_IDS,
  CUSTOM_IMAGE_GENERATION_PROVIDER_ID,
  DEFAULT_IMAGE_GENERATION_PROTOCOL,
  DEFAULT_RECOMMENDED_IMAGE_PROVIDER_ID,
  IMAGE_GENERATION_PROTOCOLS,
  getImageGenerationProtocolDefaults,
  getModelProviderPreset,
  resolveKunImageGenerationSettings,
  type BuiltInImageGenerationPresetId,
  type ImageGenerationProtocol
} from '@shared/app-settings'
import { SecretInput, SettingsCard, SettingRow, Toggle } from './settings-controls'
import { AccessibleSelect } from './ui/AccessibleSelect'
import {
  formatProviderConnectionMessage,
  getProviderConnectionTester
} from '../lib/provider-connection'

const DEFAULT_IMAGE_GENERATION = {
  enabled: false,
  providerId: '',
  protocol: DEFAULT_IMAGE_GENERATION_PROTOCOL,
  baseUrl: '',
  apiKey: '',
  model: '',
  defaultSize: '',
  timeoutMs: 180000
}

const PRESET_UI_META: Record<
  BuiltInImageGenerationPresetId,
  { labelKey: string; hintKey: string; shortName: string }
> = {
  volcengine: {
    labelKey: 'imageGenProviderVolcenginePreset',
    hintKey: 'imageGenPresetHintVolcengine',
    shortName: '火山方舟 Seedream'
  },
  dashscope: {
    labelKey: 'imageGenProviderDashScopePreset',
    hintKey: 'imageGenPresetHintDashScope',
    shortName: '阿里云百炼'
  },
  gemini: {
    labelKey: 'imageGenProviderGeminiPreset',
    hintKey: 'imageGenPresetHintGemini',
    shortName: 'Google Gemini'
  },
  openai: {
    labelKey: 'imageGenProviderOpenAiPreset',
    hintKey: 'imageGenPresetHintOpenAi',
    shortName: 'OpenAI'
  },
  minimax: {
    labelKey: 'imageGenProviderMiniMaxPreset',
    hintKey: 'imageGenPresetHintMiniMax',
    shortName: 'MiniMax'
  }
}

const PROTOCOL_LABEL_KEYS: Record<ImageGenerationProtocol, string> = {
  'openai-images': 'imageGenProtocolOpenAi',
  'dashscope-image': 'imageGenProtocolDashScope',
  'gemini-image': 'imageGenProtocolGemini',
  'minimax-image': 'imageGenProtocolMiniMax'
}

function isBuiltInImagePresetId(value: string): value is BuiltInImageGenerationPresetId {
  return (BUILT_IN_IMAGE_GENERATION_PRESET_IDS as readonly string[]).includes(value)
}

function normalizeSizeDraft(raw: string): string {
  const trimmed = raw.trim().toLowerCase()
  if (!trimmed || trimmed === 'auto') return trimmed
  const match = trimmed.match(/^(\d+)\s*[x×*]\s*(\d+)$/)
  if (!match) return ''
  return `${match[1]}x${match[2]}`
}

function clampTimeoutDraft(raw: string, fallback: number): number {
  const parsed = Number(raw.trim())
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback
  return Math.min(600000, Math.max(10000, Math.round(parsed)))
}

function protocolBaseUrlMeta(protocol: ImageGenerationProtocol): { descKey: string; placeholderKey: string } {
  switch (protocol) {
    case 'minimax-image':
      return { descKey: 'imageGenBaseUrlMiniMaxDesc', placeholderKey: 'imageGenBaseUrlMiniMaxPlaceholder' }
    case 'dashscope-image':
      return { descKey: 'imageGenBaseUrlDashScopeDesc', placeholderKey: 'imageGenBaseUrlDashScopePlaceholder' }
    case 'gemini-image':
      return { descKey: 'imageGenBaseUrlGeminiDesc', placeholderKey: 'imageGenBaseUrlGeminiPlaceholder' }
    default:
      return { descKey: 'imageGenBaseUrlDesc', placeholderKey: 'imageGenBaseUrlPlaceholder' }
  }
}

function protocolModelMeta(protocol: ImageGenerationProtocol): { descKey: string; placeholderKey: string } {
  switch (protocol) {
    case 'minimax-image':
      return { descKey: 'imageGenModelMiniMaxDesc', placeholderKey: 'imageGenModelMiniMaxPlaceholder' }
    case 'dashscope-image':
      return { descKey: 'imageGenModelDashScopeDesc', placeholderKey: 'imageGenModelDashScopePlaceholder' }
    case 'gemini-image':
      return { descKey: 'imageGenModelGeminiDesc', placeholderKey: 'imageGenModelGeminiPlaceholder' }
    default:
      return { descKey: 'imageGenModelDesc', placeholderKey: 'imageGenModelPlaceholder' }
  }
}

export function ImageGenerationSettingsSection({ ctx }: { ctx: Record<string, any> }): ReactElement {
  const {
    t,
    form,
    provider,
    kun,
    updateKun
  } = ctx
  const imageGeneration = {
    ...DEFAULT_IMAGE_GENERATION,
    ...(kun.imageGeneration ?? {})
  }
  const effectiveImageGeneration = form
    ? resolveKunImageGenerationSettings(form)
    : imageGeneration

  const allProviders: Array<{
    id: string
    name: string
    apiKey?: string
    image?: { protocol: ImageGenerationProtocol; baseUrl: string; models: string[] }
  }> = Array.isArray(provider?.providers) ? provider.providers : []
  const configuredImageProviders = allProviders.filter((item) => Boolean(item.image))

  const selectedProviderId = imageGeneration.providerId || CUSTOM_IMAGE_GENERATION_PROVIDER_ID
  const usingBuiltInPreset = isBuiltInImagePresetId(selectedProviderId)
  const activeBuiltInPreset = usingBuiltInPreset ? getModelProviderPreset(selectedProviderId) : null
  const matchingConfiguredProvider = allProviders.find((item) => item.id === selectedProviderId)
  const selectedCustomImageProvider = !usingBuiltInPreset
    ? configuredImageProviders.find((item) => item.id === selectedProviderId)
    : undefined
  const usingCustomProvider =
    selectedProviderId === CUSTOM_IMAGE_GENERATION_PROVIDER_ID ||
    (!usingBuiltInPreset && !selectedCustomImageProvider)

  const activeProtocol: ImageGenerationProtocol = usingBuiltInPreset
    ? (activeBuiltInPreset?.image?.protocol ?? DEFAULT_IMAGE_GENERATION_PROTOCOL)
    : selectedCustomImageProvider?.image?.protocol ?? imageGeneration.protocol

  const presetModelOptions: string[] = usingBuiltInPreset
    ? (activeBuiltInPreset?.image?.models ?? [])
    : usingCustomProvider
      ? (() => {
          const def = getImageGenerationProtocolDefaults(activeProtocol)
          return def.model ? [def.model] : []
        })()
      : (selectedCustomImageProvider?.image?.models ?? [])

  const reusedProviderKey = Boolean(
    usingBuiltInPreset &&
    !imageGeneration.apiKey.trim() &&
    matchingConfiguredProvider?.apiKey?.trim()
  )

  const [showImageGenApiKey, setShowImageGenApiKey] = useState(false)
  const [showAdvancedOptions, setShowAdvancedOptions] = useState(false)
  const [modelDraft, setModelDraft] = useState(imageGeneration.model || effectiveImageGeneration.model || '')
  const [defaultSizeDraft, setDefaultSizeDraft] = useState(imageGeneration.defaultSize || '')
  const [defaultSizeError, setDefaultSizeError] = useState('')
  const [timeoutDraft, setTimeoutDraft] = useState(String(imageGeneration.timeoutMs ?? 180000))
  const [testingConnection, setTestingConnection] = useState(false)
  const [connectionStatus, setConnectionStatus] = useState<{ ok: boolean; message: string } | null>(null)

  useEffect(() => {
    setModelDraft(imageGeneration.model || effectiveImageGeneration.model || '')
  }, [imageGeneration.model, effectiveImageGeneration.model])

  useEffect(() => {
    setDefaultSizeDraft(imageGeneration.defaultSize || '')
    setDefaultSizeError('')
  }, [imageGeneration.defaultSize])

  useEffect(() => {
    setTimeoutDraft(String(imageGeneration.timeoutMs ?? 180000))
  }, [imageGeneration.timeoutMs])

  const updateImageGeneration = (patch: Record<string, unknown>): void => {
    if ('apiKey' in patch || 'baseUrl' in patch || 'model' in patch || 'providerId' in patch || 'protocol' in patch) {
      setConnectionStatus(null)
    }
    updateKun({
      imageGeneration: {
        ...imageGeneration,
        ...patch
      }
    })
  }

  const applyBuiltInPreset = (
    presetId: BuiltInImageGenerationPresetId,
    overrides: Record<string, unknown> = {}
  ): void => {
    const preset = getModelProviderPreset(presetId)
    const presetImage = preset?.image
    const keepSameProviderKey = imageGeneration.providerId === presetId ? imageGeneration.apiKey : ''
    updateImageGeneration({
      providerId: presetId,
      protocol: presetImage?.protocol ?? DEFAULT_IMAGE_GENERATION_PROTOCOL,
      baseUrl: presetImage?.baseUrl ?? '',
      model: presetImage?.models?.[0] ?? '',
      apiKey: keepSameProviderKey,
      ...overrides
    })
  }

  const pickBestInitialPreset = (): BuiltInImageGenerationPresetId => {
    for (const candidateId of BUILT_IN_IMAGE_GENERATION_PRESET_IDS) {
      const configured = allProviders.find((item) => item.id === candidateId)
      if (configured?.apiKey?.trim()) {
        return candidateId
      }
    }
    return DEFAULT_RECOMMENDED_IMAGE_PROVIDER_ID
  }

  const commitModelDraft = (): void => {
    const trimmed = modelDraft.trim()
    if (trimmed !== imageGeneration.model) {
      updateImageGeneration({ model: trimmed })
    }
  }

  const commitDefaultSizeDraft = (): void => {
    const trimmed = defaultSizeDraft.trim()
    if (!trimmed) {
      setDefaultSizeError('')
      if (imageGeneration.defaultSize) updateImageGeneration({ defaultSize: '' })
      return
    }
    const normalized = normalizeSizeDraft(trimmed)
    if (!normalized) {
      setDefaultSizeError('请输入 auto 或 宽x高 格式（如 2048x2048）')
      return
    }
    setDefaultSizeError('')
    setDefaultSizeDraft(normalized)
    if (normalized !== imageGeneration.defaultSize) {
      updateImageGeneration({ defaultSize: normalized })
    }
  }

  const commitTimeoutDraft = (): void => {
    const clamped = clampTimeoutDraft(timeoutDraft, imageGeneration.timeoutMs ?? 180000)
    setTimeoutDraft(String(clamped))
    if (clamped !== imageGeneration.timeoutMs) {
      updateImageGeneration({ timeoutMs: clamped })
    }
  }

  const handleTestConnection = async (): Promise<void> => {
    setTestingConnection(true)
    setConnectionStatus(null)
    try {
      const resolved = form ? resolveKunImageGenerationSettings(form) : effectiveImageGeneration
      const protocolDefaults = getImageGenerationProtocolDefaults(activeProtocol)
      const baseUrl = (
        resolved.baseUrl ||
        activeBuiltInPreset?.image?.baseUrl ||
        protocolDefaults.baseUrl
      ).trim().replace(/\/+$/, '')
      const apiKey = (resolved.apiKey || '').trim()
      const model = (
        modelDraft.trim() ||
        resolved.model ||
        activeBuiltInPreset?.image?.models?.[0] ||
        protocolDefaults.model
      ).trim()
      const locale = typeof form?.locale === 'string' ? form.locale : 'zh'
      if (!baseUrl || !apiKey || !model) {
        const missing = [
          !baseUrl ? 'Base URL' : '',
          !apiKey ? 'API Key' : '',
          !model ? 'Model' : ''
        ].filter(Boolean)
        setConnectionStatus({
          ok: false,
          message: locale === 'en'
            ? `Incomplete settings, missing: ${missing.join(', ')}`
            : `配置不完整，缺少：${missing.join('、')}`
        })
        return
      }
      const tester = getProviderConnectionTester()
      if (!tester) {
        setConnectionStatus({
          ok: false,
          message: locale === 'en'
            ? 'Connection test is unavailable in this build.'
            : '当前环境暂不支持主进程连接检测。'
        })
        return
      }
      const resolvedProtocol = resolved.protocol
      const probeBaseUrl = resolvedProtocol === 'openai-images'
        ? baseUrl.replace(/\/images\/(?:generations|edits)$/i, '')
        : baseUrl
      const apiFormat =
        resolvedProtocol === 'minimax-image' ||
        resolvedProtocol === 'dashscope-image' ||
        resolvedProtocol === 'gemini-image'
          ? resolvedProtocol
          : 'chat_completions'
      const result = await tester({
        baseUrl: probeBaseUrl,
        apiKey,
        model,
        apiFormat,
        timeoutMs: 12_000
      })
      if (result.ok) {
        setConnectionStatus({
          ok: true,
          message: `${formatProviderConnectionMessage(result, locale)} · ${model}`
        })
      } else if (result.status === 405) {
        setConnectionStatus({
          ok: true,
          message: locale === 'en'
            ? `Endpoint reachable (HTTP 405, ${result.latencyMs}ms; GET probe unsupported, credentials ready)`
            : `端点可达（HTTP 405，${result.latencyMs}ms；接口不支持 GET 探测，凭据配置已就绪）`
        })
      } else {
        setConnectionStatus({
          ok: false,
          message: formatProviderConnectionMessage(result, locale)
        })
      }
    } catch (error) {
      setConnectionStatus({
        ok: false,
        message: `连接失败：${error instanceof Error ? error.message : String(error)}`
      })
    } finally {
      setTestingConnection(false)
    }
  }

  const builtInPresetSet = new Set<string>(BUILT_IN_IMAGE_GENERATION_PRESET_IDS)
  const providerSelectOptions = [
    ...BUILT_IN_IMAGE_GENERATION_PRESET_IDS.map((id) => ({
      value: id,
      label: t(PRESET_UI_META[id].labelKey)
    })),
    ...configuredImageProviders
      .filter((item) => !builtInPresetSet.has(item.id))
      .map((item) => ({
        value: item.id,
        label: item.name
      })),
    { value: CUSTOM_IMAGE_GENERATION_PROVIDER_ID, label: t('imageGenProviderCustom') }
  ]

  const effectiveBaseUrlDisplay = (
    imageGeneration.baseUrl ||
    effectiveImageGeneration.baseUrl ||
    activeBuiltInPreset?.image?.baseUrl ||
    ''
  ).trim()
  const effectiveModelDisplay = (
    modelDraft ||
    imageGeneration.model ||
    effectiveImageGeneration.model ||
    activeBuiltInPreset?.image?.models?.[0] ||
    ''
  ).trim()
  const effectiveTimeoutSec = Math.round((imageGeneration.timeoutMs ?? 180000) / 1000)
  const baseUrlMeta = protocolBaseUrlMeta(activeProtocol)
  const modelMeta = protocolModelMeta(activeProtocol)
  const activePresetUi = usingBuiltInPreset ? PRESET_UI_META[selectedProviderId] : null
  const activePresetDisplayName = activePresetUi
    ? (activeBuiltInPreset?.name || activePresetUi.shortName)
    : ''

  const renderBaseUrlRow = (): ReactElement => (
    <SettingRow
      title={t('imageGenBaseUrl')}
      description={t(baseUrlMeta.descKey)}
      control={
        <input
          aria-label={t('imageGenBaseUrl')}
          className="w-full min-w-0 rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30 md:max-w-md"
          value={imageGeneration.baseUrl || (usingBuiltInPreset ? (activeBuiltInPreset?.image?.baseUrl ?? '') : '')}
          placeholder={t(baseUrlMeta.placeholderKey)}
          onChange={(e) => updateImageGeneration({ baseUrl: e.target.value })}
        />
      }
    />
  )

  const renderModelRow = (): ReactElement => (
    <SettingRow
      title={t('imageGenModel')}
      description={t(modelMeta.descKey)}
      control={
        <div className="grid w-full min-w-0 gap-2 md:max-w-md">
          <input
            aria-label={t('imageGenModel')}
            list="image-generation-model-options"
            className="w-full min-w-0 rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
            value={modelDraft}
            placeholder={t(modelMeta.placeholderKey)}
            onChange={(e) => setModelDraft(e.target.value)}
            onBlur={commitModelDraft}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitModelDraft()
            }}
          />
          <datalist id="image-generation-model-options">
            {presetModelOptions.map((model: string) => (
              <option key={model} value={model} />
            ))}
          </datalist>
          {presetModelOptions.length > 1 ? (
            <div className="flex flex-wrap gap-1.5">
              {presetModelOptions.map((modelOption) => {
                const selected = modelDraft.trim() === modelOption
                return (
                  <button
                    key={modelOption}
                    type="button"
                    onClick={() => {
                      setModelDraft(modelOption)
                      updateImageGeneration({ model: modelOption })
                    }}
                    className={`rounded-md border px-2 py-0.5 text-[11.5px] transition ${
                      selected
                        ? 'border-accent/45 bg-accent/10 font-medium text-accent'
                        : 'border-ds-border-muted bg-ds-subtle/50 text-ds-muted hover:border-ds-border hover:text-ds-ink'
                    }`}
                  >
                    {modelOption}
                  </button>
                )
              })}
            </div>
          ) : null}
        </div>
      }
    />
  )

  const renderDefaultSizeRow = (): ReactElement => (
    <SettingRow
      title={t('imageGenDefaultSize')}
      description={t('imageGenDefaultSizeDesc')}
      control={
        <div className="grid gap-1">
          <input
            aria-label={t('imageGenDefaultSize')}
            className="w-40 rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
            value={defaultSizeDraft}
            placeholder={selectedProviderId === 'volcengine' ? '2304x1728' : '1024x1024'}
            onChange={(e) => {
              setDefaultSizeDraft(e.target.value)
              if (defaultSizeError) setDefaultSizeError('')
            }}
            onBlur={commitDefaultSizeDraft}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitDefaultSizeDraft()
            }}
          />
          {defaultSizeError ? (
            <span className="text-[12px] text-rose-600 dark:text-rose-300">{defaultSizeError}</span>
          ) : null}
        </div>
      }
    />
  )

  const renderTimeoutRow = (): ReactElement => (
    <SettingRow
      title={t('imageGenTimeout')}
      description={t('imageGenTimeoutDesc')}
      control={
        <input
          aria-label={t('imageGenTimeout')}
          type="number"
          min={10000}
          max={600000}
          step={10000}
          className="w-32 rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
          value={timeoutDraft}
          onChange={(e) => setTimeoutDraft(e.target.value)}
          onBlur={commitTimeoutDraft}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commitTimeoutDraft()
          }}
        />
      }
    />
  )

  return (
    <SettingsCard title={t('imageGen')}>
      <SettingRow
        title={t('imageGenEnabled')}
        description={t('imageGenEnabledDesc')}
        control={
          <Toggle
            ariaLabel={t('imageGenEnabled')}
            testId="settings-toggle-image-gen-enabled"
            checked={imageGeneration.enabled}
            onChange={(enabled) => {
              const isBlankConfig =
                !imageGeneration.providerId &&
                !imageGeneration.baseUrl.trim() &&
                !imageGeneration.apiKey.trim() &&
                !imageGeneration.model.trim()
              if (enabled && isBlankConfig) {
                applyBuiltInPreset(pickBestInitialPreset(), { enabled: true })
                return
              }
              updateImageGeneration({ enabled })
            }}
          />
        }
      />
      {imageGeneration.enabled ? (
        <>
          <SettingRow
            title={t('imageGenProvider')}
            description={t('imageGenProviderDesc')}
            control={
              <div className="w-full min-w-0 md:max-w-md">
                <AccessibleSelect
                  ariaLabel={t('imageGenProvider')}
                  testId="settings-select-image-gen-provider"
                  value={usingCustomProvider ? CUSTOM_IMAGE_GENERATION_PROVIDER_ID : selectedProviderId}
                  options={providerSelectOptions}
                  onChange={(providerId) => {
                    if (isBuiltInImagePresetId(providerId)) {
                      applyBuiltInPreset(providerId)
                      setShowAdvancedOptions(false)
                      return
                    }
                    const nextProvider = configuredImageProviders.find(
                      (item) => item.id === providerId
                    )
                    updateImageGeneration({
                      providerId,
                      baseUrl: providerId === CUSTOM_IMAGE_GENERATION_PROVIDER_ID ? imageGeneration.baseUrl : '',
                      apiKey: providerId === CUSTOM_IMAGE_GENERATION_PROVIDER_ID ? imageGeneration.apiKey : '',
                      protocol: providerId === CUSTOM_IMAGE_GENERATION_PROVIDER_ID
                        ? imageGeneration.protocol
                        : nextProvider?.image?.protocol ?? DEFAULT_IMAGE_GENERATION_PROTOCOL,
                      model: providerId === CUSTOM_IMAGE_GENERATION_PROVIDER_ID
                        ? imageGeneration.model
                        : nextProvider?.image?.models?.[0] ?? ''
                    })
                  }}
                />
                {!usingCustomProvider && !usingBuiltInPreset && !selectedCustomImageProvider?.apiKey?.trim() ? (
                  <p className="mt-2 text-[12px] text-amber-700 dark:text-amber-300">
                    {t('imageGenProviderMissingKey', {
                      provider: selectedCustomImageProvider?.name ?? selectedProviderId
                    })}
                  </p>
                ) : null}
              </div>
            }
          />

          {usingBuiltInPreset && activePresetUi ? (
            <>
              <SettingRow
                title={t('imageGenApiKey')}
                description={t('imageGenPresetApiKeyDesc', { provider: activePresetDisplayName })}
                control={
                  <div className="grid w-full min-w-0 gap-2 md:max-w-md">
                    <SecretInput
                      ariaLabel={t('imageGenApiKey')}
                      testId="settings-input-image-gen-api-key"
                      value={imageGeneration.apiKey}
                      onChange={(value) => updateImageGeneration({ apiKey: value })}
                      placeholder={
                        reusedProviderKey
                          ? t('imageGenPresetApiKeyReusedPlaceholder', { provider: activePresetDisplayName })
                          : t('imageGenPresetApiKeyPlaceholder', { provider: activePresetDisplayName })
                      }
                      visible={showImageGenApiKey}
                      onToggleVisibility={() => setShowImageGenApiKey((value) => !value)}
                      autoComplete="off"
                      showLabel={t('showSecret')}
                      hideLabel={t('hideSecret')}
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                      {reusedProviderKey ? (
                        <span className="text-emerald-700 dark:text-emerald-300">
                          {t('imageGenPresetApiKeyReusedBadge', { provider: activePresetDisplayName })}
                        </span>
                      ) : activeBuiltInPreset?.apiKeyUrl ? (
                        <button
                          type="button"
                          onClick={() => void window.workwise?.openExternal?.(activeBuiltInPreset.apiKeyUrl)?.catch(() => undefined)}
                          className="inline-flex items-center gap-1 font-medium text-accent hover:underline"
                        >
                          <span>{t('imageGenPresetGetKey', { provider: activePresetDisplayName })}</span>
                          <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        </button>
                      ) : null}
                    </div>
                  </div>
                }
              />

              <div className="px-4 py-3 sm:px-5">
                <div
                  data-testid="settings-image-gen-preset-defaults-summary"
                  className="grid gap-2 rounded-xl border border-ds-border-muted bg-ds-subtle/60 px-3.5 py-2.5 text-[12px]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2 text-ds-muted">
                      <Sparkles className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                      <span className="break-words leading-5">
                        {t('imageGenPresetDefaultsSummary', {
                          protocol: t(PROTOCOL_LABEL_KEYS[activeProtocol]),
                          baseUrl: effectiveBaseUrlDisplay,
                          model: effectiveModelDisplay,
                          timeoutSec: effectiveTimeoutSec
                        })}
                      </span>
                    </div>
                    <button
                      type="button"
                      data-testid="settings-image-gen-advanced-toggle"
                      onClick={() => setShowAdvancedOptions((prev) => !prev)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium text-accent transition hover:bg-accent/10"
                    >
                      <span>{showAdvancedOptions ? t('imageGenAdvancedHide') : t('imageGenAdvancedShow')}</span>
                      {showAdvancedOptions ? (
                        <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                  <p className="pl-5.5 text-[11.5px] leading-5 text-ds-faint">
                    {t(activePresetUi.hintKey)}
                  </p>
                </div>
              </div>

              {showAdvancedOptions ? (
                <>
                  {renderBaseUrlRow()}
                  {renderModelRow()}
                  {renderDefaultSizeRow()}
                  {renderTimeoutRow()}
                </>
              ) : null}
            </>
          ) : (
            <>
              {usingCustomProvider ? (
                <>
                  <SettingRow
                    title={t('imageGenProtocol')}
                    description={t('imageGenProtocolDesc')}
                    control={
                      <AccessibleSelect
                        ariaLabel={t('imageGenProtocol')}
                        testId="settings-select-image-gen-protocol"
                        value={imageGeneration.protocol}
                        options={IMAGE_GENERATION_PROTOCOLS.map((protocol) => ({
                          value: protocol,
                          label: t(PROTOCOL_LABEL_KEYS[protocol])
                        }))}
                        onChange={(protocol) => {
                          const prevDefaults = getImageGenerationProtocolDefaults(imageGeneration.protocol)
                          const nextDefaults = getImageGenerationProtocolDefaults(protocol)
                          const shouldReplaceBaseUrl =
                            !imageGeneration.baseUrl.trim() ||
                            imageGeneration.baseUrl.trim() === prevDefaults.baseUrl
                          const shouldReplaceModel =
                            !imageGeneration.model.trim() ||
                            imageGeneration.model.trim() === prevDefaults.model
                          updateImageGeneration({
                            protocol,
                            ...(shouldReplaceBaseUrl ? { baseUrl: nextDefaults.baseUrl } : {}),
                            ...(shouldReplaceModel ? { model: nextDefaults.model } : {})
                          })
                        }}
                      />
                    }
                  />
                  {renderBaseUrlRow()}
                  <SettingRow
                    title={t('imageGenApiKey')}
                    description={t('imageGenApiKeyDesc')}
                    control={
                      <SecretInput
                        ariaLabel={t('imageGenApiKey')}
                        testId="settings-input-image-gen-api-key"
                        value={imageGeneration.apiKey}
                        onChange={(value) => updateImageGeneration({ apiKey: value })}
                        visible={showImageGenApiKey}
                        onToggleVisibility={() => setShowImageGenApiKey((value) => !value)}
                        autoComplete="off"
                        showLabel={t('showSecret')}
                        hideLabel={t('hideSecret')}
                        className="md:max-w-md"
                      />
                    }
                  />
                </>
              ) : null}
              {renderModelRow()}
              {renderDefaultSizeRow()}
              {renderTimeoutRow()}
            </>
          )}

          <SettingRow
            title={t('testConnection', { defaultValue: '测试连接' })}
            description={t('imageGenTestConnectionDesc', { defaultValue: '校验当前图像生成服务地址、密钥与模型配置是否可达。' })}
            control={
              <div className="grid gap-1.5">
                <button
                  type="button"
                  data-testid="settings-btn-image-gen-test"
                  disabled={testingConnection}
                  onClick={() => void handleTestConnection()}
                  className="inline-flex h-9 w-fit items-center gap-2 rounded-lg border border-ds-border bg-ds-card px-3.5 text-[13px] font-medium text-ds-ink shadow-sm transition hover:bg-ds-hover disabled:cursor-not-allowed disabled:opacity-55"
                >
                  {testingConnection ? t('testing', { defaultValue: '测试中…' }) : t('testConnection', { defaultValue: '测试连接' })}
                </button>
                {connectionStatus ? (
                  <p className={`text-[12px] ${connectionStatus.ok ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-600 dark:text-rose-300'}`}>
                    {connectionStatus.message}
                  </p>
                ) : null}
              </div>
            }
          />
        </>
      ) : null}
    </SettingsCard>
  )
}
