import { useEffect, useState, type ReactElement } from 'react'
import {
  CUSTOM_IMAGE_GENERATION_PROVIDER_ID,
  DEFAULT_IMAGE_GENERATION_PROTOCOL,
  IMAGE_GENERATION_PROTOCOLS,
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
  const imageProviders = (provider?.providers ?? []).filter((item: {
    image?: unknown
  }) => Boolean(item.image))
  const selectedProviderId = imageGeneration.providerId || CUSTOM_IMAGE_GENERATION_PROVIDER_ID
  const selectedImageProvider = imageProviders.find((item: { id: string }) => item.id === selectedProviderId)
  const usingCustomProvider = selectedProviderId === CUSTOM_IMAGE_GENERATION_PROVIDER_ID || !selectedImageProvider
  const selectedProviderImage = selectedImageProvider?.image
  const imageModelOptions = usingCustomProvider
    ? []
    : selectedProviderImage?.models ?? []
  const [showImageGenApiKey, setShowImageGenApiKey] = useState(false)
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
      const baseUrl = (resolved.baseUrl || '').trim().replace(/\/+$/, '')
      const apiKey = (resolved.apiKey || '').trim()
      const model = (modelDraft.trim() || resolved.model || '').trim()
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
            onChange={(enabled) => updateImageGeneration({ enabled })}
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
                  options={[
                    ...imageProviders.map((item: { id: string; name: string }) => ({
                      value: item.id,
                      label: item.name
                    })),
                    { value: CUSTOM_IMAGE_GENERATION_PROVIDER_ID, label: t('imageGenProviderCustom') }
                  ]}
                  onChange={(providerId) => {
                    const nextProvider = imageProviders.find((item: { id: string }) => item.id === providerId)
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
                {!usingCustomProvider && !selectedImageProvider?.apiKey?.trim() ? (
                  <p className="mt-2 text-[12px] text-amber-700 dark:text-amber-300">
                    {t('imageGenProviderMissingKey', { provider: selectedImageProvider?.name ?? selectedProviderId })}
                  </p>
                ) : null}
              </div>
            }
          />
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
                    onChange={(protocol) => updateImageGeneration({ protocol })}
                  />
                }
              />
              <SettingRow
                title={t('imageGenBaseUrl')}
                description={t('imageGenBaseUrlDesc')}
                control={
                  <input
                    aria-label={t('imageGenBaseUrl')}
                    className="w-full min-w-0 rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30 md:max-w-md"
                    value={imageGeneration.baseUrl}
                    placeholder={t('imageGenBaseUrlPlaceholder')}
                    onChange={(e) => updateImageGeneration({ baseUrl: e.target.value })}
                  />
                }
              />
              <SettingRow
                title={t('imageGenApiKey')}
                description={t('imageGenApiKeyDesc')}
                control={
                  <SecretInput
                    ariaLabel={t('imageGenApiKey')}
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
          <SettingRow
            title={t('imageGenModel')}
            description={t('imageGenModelDesc')}
            control={
              <div className="w-full min-w-0 md:max-w-md">
                <input
                  aria-label={t('imageGenModel')}
                  list="image-generation-model-options"
                  className="w-full min-w-0 rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                  value={modelDraft}
                  placeholder={t('imageGenModelPlaceholder')}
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
          <SettingRow
            title={t('testConnection', { defaultValue: '测试连接' })}
            description={t('imageGenTestConnectionDesc', { defaultValue: '校验当前图像生成服务地址、密钥与模型配置是否可达。' })}
            control={
              <div className="grid gap-1.5">
                <button
                  type="button"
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
