import { useEffect, useState, type ReactElement } from 'react'
import { ChevronDown, ChevronUp, ExternalLink, Sparkles } from 'lucide-react'
import {
  CUSTOM_IMAGE_GENERATION_PROVIDER_ID,
  DEFAULT_IMAGE_GENERATION_PROTOCOL,
  DEFAULT_MINIMAX_IMAGE_BASE_URL,
  DEFAULT_MINIMAX_IMAGE_MODEL,
  DEFAULT_MINIMAX_IMAGE_PROVIDER_ID,
  IMAGE_GENERATION_PROTOCOLS,
  getModelProviderPreset,
  resolveKunImageGenerationSettings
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

  const minimaxPreset = getModelProviderPreset(DEFAULT_MINIMAX_IMAGE_PROVIDER_ID)
  const configuredImageProviders = (provider?.providers ?? []).filter((item: {
    image?: unknown
  }) => Boolean(item.image))
  const configuredMiniMaxProvider = (provider?.providers ?? []).find(
    (item: { id: string }) => item.id === DEFAULT_MINIMAX_IMAGE_PROVIDER_ID
  )

  const selectedProviderId = imageGeneration.providerId || CUSTOM_IMAGE_GENERATION_PROVIDER_ID
  const usingMiniMaxPreset = selectedProviderId === DEFAULT_MINIMAX_IMAGE_PROVIDER_ID
  const selectedImageProvider = configuredImageProviders.find(
    (item: { id: string }) => item.id === selectedProviderId
  )
  const usingCustomProvider =
    selectedProviderId === CUSTOM_IMAGE_GENERATION_PROVIDER_ID ||
    (!usingMiniMaxPreset && !selectedImageProvider)
  const isMiniMaxProtocol =
    usingMiniMaxPreset || imageGeneration.protocol === 'minimax-image'

  const selectedProviderImage = usingMiniMaxPreset
    ? (configuredMiniMaxProvider?.image ?? minimaxPreset?.image)
    : selectedImageProvider?.image
  const imageModelOptions: string[] = usingCustomProvider
    ? (imageGeneration.protocol === 'minimax-image' ? [DEFAULT_MINIMAX_IMAGE_MODEL] : [])
    : selectedProviderImage?.models ?? []

  const reusedMiniMaxKey = Boolean(
    usingMiniMaxPreset &&
    !imageGeneration.apiKey.trim() &&
    configuredMiniMaxProvider?.apiKey?.trim()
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
    updateKun({
      imageGeneration: {
        ...imageGeneration,
        ...patch
      }
    })
  }

  const applyMiniMaxPreset = (overrides: Record<string, unknown> = {}): void => {
    const presetBaseUrl = minimaxPreset?.image?.baseUrl ?? DEFAULT_MINIMAX_IMAGE_BASE_URL
    const presetModel = minimaxPreset?.image?.models?.[0] ?? DEFAULT_MINIMAX_IMAGE_MODEL
    updateImageGeneration({
      providerId: DEFAULT_MINIMAX_IMAGE_PROVIDER_ID,
      protocol: 'minimax-image',
      baseUrl: presetBaseUrl,
      model: presetModel,
      ...overrides
    })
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
      setDefaultSizeError('请输入 auto 或 宽x高 格式（如 1024x1024）')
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
      const baseUrl = (
        resolved.baseUrl ||
        (isMiniMaxProtocol ? DEFAULT_MINIMAX_IMAGE_BASE_URL : '')
      ).trim().replace(/\/+$/, '')
      const apiKey = (resolved.apiKey || '').trim()
      const model = (
        modelDraft.trim() ||
        resolved.model ||
        (isMiniMaxProtocol ? DEFAULT_MINIMAX_IMAGE_MODEL : '')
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
      const probeBaseUrl = resolved.protocol === 'minimax-image'
        ? baseUrl
        : baseUrl.replace(/\/images\/(?:generations|edits)$/i, '')
      const result = await tester({
        baseUrl: probeBaseUrl,
        apiKey,
        model,
        apiFormat: resolved.protocol === 'minimax-image' ? 'minimax-image' : 'chat_completions',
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

  const providerSelectOptions = [
    {
      value: DEFAULT_MINIMAX_IMAGE_PROVIDER_ID,
      label: t('imageGenProviderMiniMaxPreset')
    },
    ...configuredImageProviders
      .filter((item: { id: string }) => item.id !== DEFAULT_MINIMAX_IMAGE_PROVIDER_ID)
      .map((item: { id: string; name: string }) => ({
        value: item.id,
        label: item.name
      })),
    { value: CUSTOM_IMAGE_GENERATION_PROVIDER_ID, label: t('imageGenProviderCustom') }
  ]

  const effectiveBaseUrlDisplay =
    (imageGeneration.baseUrl || effectiveImageGeneration.baseUrl || DEFAULT_MINIMAX_IMAGE_BASE_URL).trim()
  const effectiveModelDisplay =
    (modelDraft || imageGeneration.model || effectiveImageGeneration.model || DEFAULT_MINIMAX_IMAGE_MODEL).trim()
  const effectiveTimeoutSec = Math.round((imageGeneration.timeoutMs ?? 180000) / 1000)

  const renderBaseUrlRow = (): ReactElement => (
    <SettingRow
      title={t('imageGenBaseUrl')}
      description={isMiniMaxProtocol ? t('imageGenBaseUrlMiniMaxDesc') : t('imageGenBaseUrlDesc')}
      control={
        <input
          aria-label={t('imageGenBaseUrl')}
          className="w-full min-w-0 rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30 md:max-w-md"
          value={imageGeneration.baseUrl || (usingMiniMaxPreset ? DEFAULT_MINIMAX_IMAGE_BASE_URL : '')}
          placeholder={isMiniMaxProtocol ? t('imageGenBaseUrlMiniMaxPlaceholder') : t('imageGenBaseUrlPlaceholder')}
          onChange={(e) => updateImageGeneration({ baseUrl: e.target.value })}
        />
      }
    />
  )

  const renderModelRow = (): ReactElement => (
    <SettingRow
      title={t('imageGenModel')}
      description={isMiniMaxProtocol ? t('imageGenModelMiniMaxDesc') : t('imageGenModelDesc')}
      control={
        <div className="w-full min-w-0 md:max-w-md">
          <input
            aria-label={t('imageGenModel')}
            list="image-generation-model-options"
            className="w-full min-w-0 rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
            value={modelDraft}
            placeholder={isMiniMaxProtocol ? t('imageGenModelMiniMaxPlaceholder') : t('imageGenModelPlaceholder')}
            onChange={(e) => setModelDraft(e.target.value)}
            onBlur={commitModelDraft}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitModelDraft()
            }}
          />
          <datalist id="image-generation-model-options">
            {imageModelOptions.map((model: string) => (
              <option key={model} value={model} />
            ))}
          </datalist>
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
            placeholder="1024x1024"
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
                applyMiniMaxPreset({ enabled: true })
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
                    if (providerId === DEFAULT_MINIMAX_IMAGE_PROVIDER_ID) {
                      applyMiniMaxPreset()
                      setShowAdvancedOptions(false)
                      setConnectionStatus(null)
                      return
                    }
                    const nextProvider = configuredImageProviders.find(
                      (item: { id: string }) => item.id === providerId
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
                    setConnectionStatus(null)
                  }}
                />
                {!usingCustomProvider && !usingMiniMaxPreset && !selectedImageProvider?.apiKey?.trim() ? (
                  <p className="mt-2 text-[12px] text-amber-700 dark:text-amber-300">
                    {t('imageGenProviderMissingKey', { provider: selectedImageProvider?.name ?? selectedProviderId })}
                  </p>
                ) : null}
              </div>
            }
          />

          {usingMiniMaxPreset ? (
            <>
              <SettingRow
                title={t('imageGenApiKey')}
                description={t('imageGenMiniMaxApiKeyDesc')}
                control={
                  <div className="grid w-full min-w-0 gap-2 md:max-w-md">
                    <SecretInput
                      ariaLabel={t('imageGenApiKey')}
                      testId="settings-input-image-gen-api-key"
                      value={imageGeneration.apiKey}
                      onChange={(value) => updateImageGeneration({ apiKey: value })}
                      placeholder={
                        reusedMiniMaxKey
                          ? t('imageGenMiniMaxApiKeyReusedPlaceholder')
                          : t('imageGenMiniMaxApiKeyPlaceholder')
                      }
                      visible={showImageGenApiKey}
                      onToggleVisibility={() => setShowImageGenApiKey((value) => !value)}
                      autoComplete="off"
                      showLabel={t('showSecret')}
                      hideLabel={t('hideSecret')}
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                      {reusedMiniMaxKey ? (
                        <span className="text-emerald-700 dark:text-emerald-300">
                          {t('imageGenMiniMaxApiKeyReusedBadge')}
                        </span>
                      ) : minimaxPreset?.apiKeyUrl ? (
                        <button
                          type="button"
                          onClick={() => void window.workwise?.openExternal?.(minimaxPreset.apiKeyUrl)?.catch(() => undefined)}
                          className="inline-flex items-center gap-1 font-medium text-accent hover:underline"
                        >
                          <span>{t('imageGenMiniMaxGetKey')}</span>
                          <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        </button>
                      ) : null}
                    </div>
                  </div>
                }
              />

              <div className="px-4 py-3 sm:px-5">
                <div
                  data-testid="settings-image-gen-minimax-defaults-summary"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-ds-border-muted bg-ds-subtle/60 px-3.5 py-2.5 text-[12px]"
                >
                  <div className="flex min-w-0 items-center gap-2 text-ds-muted">
                    <Sparkles className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                    <span className="break-all leading-5">
                      {t('imageGenMiniMaxDefaultsSummary', {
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
                          label: t(protocol === 'minimax-image' ? 'imageGenProtocolMiniMax' : 'imageGenProtocolOpenAi')
                        }))}
                        onChange={(protocol) => {
                          if (protocol === 'minimax-image') {
                            updateImageGeneration({
                              protocol,
                              baseUrl: imageGeneration.baseUrl.trim() || DEFAULT_MINIMAX_IMAGE_BASE_URL,
                              model: imageGeneration.model.trim() || DEFAULT_MINIMAX_IMAGE_MODEL
                            })
                            return
                          }
                          updateImageGeneration({ protocol })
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
