import { type ReactElement, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  DEFAULT_DEEPSEEK_BASE_URL,
  DEFAULT_MODEL_PROVIDER_ID,
  getActiveAgentApiKey,
  getManagedRuntimeSettings,
  getModelProviderPreset,
  getModelProviderSettings,
  modelProviderPresetProfile,
  normalizeAppSettings,
  type AppSettingsPatch,
  type AppSettingsV1,
  type ModelEndpointFormat,
  type ModelProviderProfileV1
} from '@shared/app-settings'
import { rendererRuntimeClient } from '../agent/runtime-client'
import { applyTheme } from '../lib/apply-theme'
import { describeRuntimeError, type RuntimeErrorView } from '../lib/format-runtime-error'
import {
  formatProviderConnectionMessage,
  getProviderConnectionTester,
  getProviderReferenceLinks,
  isLocalProviderWithoutKey,
  isProviderConfigured
} from '../lib/provider-connection'
import { TechnicalDetails } from './ui/TechnicalDetails'
import { useChatStore } from '../store/chat-store'
import { Eye, EyeOff, ExternalLink, Loader2, Monitor, Moon, PlugZap, Sparkles, Sun, X } from 'lucide-react'
import { initialSetupSettingsPatch } from './initial-setup-settings'

type ThemePref = AppSettingsV1['theme']
type SetupFormPatch = AppSettingsPatch

type QuickProviderChoiceId = 'deepseek' | 'minimax' | 'openai' | 'anthropic' | 'ollama' | 'custom'

type QuickProviderChoice = {
  id: QuickProviderChoiceId
  labelKey: string
  fallbackLabel: string
  defaultBaseUrl: string
  endpointFormat: ModelEndpointFormat
  defaultModels: string[]
  apiKeyPlaceholder: string
  apiKeyUrl?: string
}

const QUICK_PROVIDER_CHOICES: QuickProviderChoice[] = [
  {
    id: 'deepseek',
    labelKey: 'firstRunProviderDeepSeek',
    fallbackLabel: 'DeepSeek 默认',
    defaultBaseUrl: DEFAULT_DEEPSEEK_BASE_URL,
    endpointFormat: 'chat_completions',
    defaultModels: ['deepseek-flash'],
    apiKeyPlaceholder: 'sk-...',
    apiKeyUrl: 'https://platform.deepseek.com/api_keys'
  },
  {
    id: 'minimax',
    labelKey: 'firstRunProviderMiniMax',
    fallbackLabel: 'MiniMax',
    defaultBaseUrl: 'https://api.minimaxi.com/anthropic',
    endpointFormat: 'messages',
    defaultModels: ['MiniMax-M2.5', 'MiniMax-M2.7'],
    apiKeyPlaceholder: 'sk-...',
    apiKeyUrl: 'https://platform.minimaxi.com/user-center/basic-information/interface-key'
  },
  {
    id: 'openai',
    labelKey: 'firstRunProviderOpenAI',
    fallbackLabel: 'OpenAI',
    defaultBaseUrl: 'https://api.openai.com/v1',
    endpointFormat: 'chat_completions',
    defaultModels: ['gpt-4.1', 'gpt-4o'],
    apiKeyPlaceholder: 'sk-...',
    apiKeyUrl: 'https://platform.openai.com/api-keys'
  },
  {
    id: 'anthropic',
    labelKey: 'firstRunProviderAnthropic',
    fallbackLabel: 'Anthropic',
    defaultBaseUrl: 'https://api.anthropic.com',
    endpointFormat: 'messages',
    defaultModels: ['claude-sonnet-4-20250514', 'claude-opus-4-20250514'],
    apiKeyPlaceholder: 'sk-ant-...',
    apiKeyUrl: 'https://console.anthropic.com/settings/keys'
  },
  {
    id: 'ollama',
    labelKey: 'firstRunProviderOllama',
    fallbackLabel: 'Ollama 本地',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    endpointFormat: 'chat_completions',
    defaultModels: ['qwen2.5:14b', 'llama3.2'],
    apiKeyPlaceholder: 'Optional (local)',
    apiKeyUrl: 'https://ollama.com/download'
  },
  {
    id: 'custom',
    labelKey: 'firstRunProviderCustom',
    fallbackLabel: '自定义',
    defaultBaseUrl: 'https://api.example.com/v1',
    endpointFormat: 'chat_completions',
    defaultModels: [],
    apiKeyPlaceholder: 'sk-...'
  }
]

const themeOptions: { value: ThemePref; icon: typeof Sun; labelKey: string }[] = [
  { value: 'system', icon: Monitor, labelKey: 'themeSystem' },
  { value: 'light', icon: Sun, labelKey: 'themeLight' },
  { value: 'dark', icon: Moon, labelKey: 'themeDark' }
]
const DEEPSEEK_API_KEYS_URL = 'https://platform.deepseek.com/api_keys'

function resolveQuickProviderChoiceId(providerId: string | undefined): QuickProviderChoiceId {
  const normalized = (providerId ?? '').trim().toLowerCase()
  if (!normalized || normalized === DEFAULT_MODEL_PROVIDER_ID) return 'deepseek'
  if (normalized === 'minimax' || normalized === 'openai' || normalized === 'anthropic' || normalized === 'ollama') {
    return normalized
  }
  return 'custom'
}

function buildQuickProviderProfile(
  choice: QuickProviderChoice,
  existing?: ModelProviderProfileV1
): ModelProviderProfileV1 {
  const sharedPreset = getModelProviderPreset(choice.id)
  if (sharedPreset) {
    const presetProfile = modelProviderPresetProfile(sharedPreset, existing?.apiKey ?? '')
    return {
      ...presetProfile,
      name: existing?.name?.trim() || presetProfile.name,
      baseUrl: existing?.baseUrl?.trim() || presetProfile.baseUrl,
      models: existing?.models?.length ? existing.models : presetProfile.models
    }
  }
  return {
    id: choice.id,
    name: existing?.name?.trim() || choice.fallbackLabel,
    apiKey: existing?.apiKey ?? '',
    baseUrl: existing?.baseUrl?.trim() || choice.defaultBaseUrl,
    endpointFormat: existing?.endpointFormat ?? choice.endpointFormat,
    models: existing?.models?.length ? existing.models : [...choice.defaultModels]
  }
}

export function InitialSetupDialog(): ReactElement {
  const { t } = useTranslation('settings')
  const initialSetupMode = useChatStore((s) => s.initialSetupMode)
  const closeInitialSetup = useChatStore((s) => s.closeInitialSetup)
  const applyI18n = useChatStore((s) => s.applyI18nFromSettings)
  const reloadUiSettings = useChatStore((s) => s.reloadUiSettings)
  const probeRuntime = useChatStore((s) => s.probeRuntime)
  const openWrite = useChatStore((s) => s.openWrite)

  const [form, setForm] = useState<AppSettingsV1 | null>(null)
  const [selectedChoiceId, setSelectedChoiceId] = useState<QuickProviderChoiceId>('deepseek')
  const [showApiKey, setShowApiKey] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testingConnection, setTestingConnection] = useState(false)
  const [connectionStatus, setConnectionStatus] = useState<{ ok: boolean; message: string } | null>(null)
  const [error, setError] = useState<RuntimeErrorView | null>(null)
  const formRef = useRef<AppSettingsV1 | null>(null)
  const isPreview = initialSetupMode === 'preview'
  const provider = form ? getModelProviderSettings(form) : null
  const kun = form ? getManagedRuntimeSettings(form) : null
  const selectedChoice = QUICK_PROVIDER_CHOICES.find((item) => item.id === selectedChoiceId) ?? QUICK_PROVIDER_CHOICES[0]!
  const activeProfileId = selectedChoiceId === 'custom'
    ? (kun?.providerId && !['deepseek', 'minimax', 'openai', 'anthropic', 'ollama'].includes(kun.providerId)
        ? kun.providerId
        : 'custom-provider')
    : selectedChoiceId
  const activeProfile: ModelProviderProfileV1 | null = provider
    ? (provider.providers.find((item) => item.id === activeProfileId) ??
        (selectedChoiceId === 'deepseek'
          ? provider.providers.find((item) => item.id === DEFAULT_MODEL_PROVIDER_ID) ?? null
          : null))
    : null
  const activeApiKeyValue = selectedChoiceId === 'deepseek'
    ? (provider?.apiKey ?? '')
    : (activeProfile?.apiKey ?? '')
  const activeBaseUrlValue = selectedChoiceId === 'deepseek'
    ? (provider?.baseUrl ?? '')
    : (activeProfile?.baseUrl ?? selectedChoice.defaultBaseUrl)
  const activeLinks = getProviderReferenceLinks(selectedChoiceId)
  const apiKeyUrl = activeLinks.apiKeyUrl || selectedChoice.apiKeyUrl || (selectedChoiceId === 'deepseek' ? DEEPSEEK_API_KEYS_URL : undefined)

  const setCurrentForm = (next: AppSettingsV1 | null): void => {
    formRef.current = next
    setForm(next)
  }

  useEffect(() => {
    let cancelled = false
    void rendererRuntimeClient
      .getSettings({ forceRefresh: true })
      .then((s) => {
        if (!cancelled) {
          setCurrentForm(s)
          const loadedKun = getManagedRuntimeSettings(s)
          setSelectedChoiceId(resolveQuickProviderChoiceId(loadedKun.providerId))
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(describeRuntimeError(e, t('firstRunLoadSettingsFailed')))
      })
    return () => { cancelled = true }
  }, [t])

  const updateForm = (patch: SetupFormPatch) => {
    const current = formRef.current
    if (!current) return
    const next = normalizeAppSettings({
      ...current,
      ...patch,
      provider: {
        ...current.provider,
        ...(patch.provider ?? {})
      },
      agents: {
        ...current.agents,
        kun: {
          ...current.agents.kun,
          ...(patch.agents?.kun ?? {})
        }
      }
    } as AppSettingsV1)
    setCurrentForm(next)
  }

  const selectQuickProvider = (choiceId: QuickProviderChoiceId): void => {
    const current = formRef.current
    setSelectedChoiceId(choiceId)
    setConnectionStatus(null)
    setError(null)
    if (!current) return
    const currentProvider = getModelProviderSettings(current)
    const choice = QUICK_PROVIDER_CHOICES.find((item) => item.id === choiceId) ?? QUICK_PROVIDER_CHOICES[0]!
    if (choiceId === 'deepseek') {
      updateForm({
        agents: {
          kun: {
            providerId: DEFAULT_MODEL_PROVIDER_ID,
            model: 'deepseek-flash'
          }
        }
      })
      return
    }
    const targetId = choiceId === 'custom' ? 'custom-provider' : choiceId
    const existing = currentProvider.providers.find((item) => item.id === targetId)
    const profile = existing ?? {
      ...buildQuickProviderProfile(choice),
      id: targetId
    }
    const nextProviders = existing
      ? currentProvider.providers
      : [...currentProvider.providers, profile]
    updateForm({
      provider: {
        providers: nextProviders
      },
      agents: {
        kun: {
          providerId: targetId,
          ...(profile.models[0] ? { model: profile.models[0] } : {})
        }
      }
    })
  }

  const updateActiveProviderFields = (patch: { apiKey?: string; baseUrl?: string; models?: string[] }): void => {
    const current = formRef.current
    if (!current) return
    setConnectionStatus(null)
    const currentProvider = getModelProviderSettings(current)
    if (selectedChoiceId === 'deepseek') {
      const nextProviders = patch.models
        ? currentProvider.providers.map((item) =>
            item.id === DEFAULT_MODEL_PROVIDER_ID ? { ...item, models: patch.models! } : item
          )
        : currentProvider.providers
      updateForm({
        provider: {
          ...(patch.apiKey !== undefined ? { apiKey: patch.apiKey } : {}),
          ...(patch.baseUrl !== undefined ? { baseUrl: patch.baseUrl } : {}),
          ...(patch.models ? { providers: nextProviders } : {})
        }
      })
      return
    }
    const existing = currentProvider.providers.find((item) => item.id === activeProfileId)
    const baseProfile = existing ?? {
      ...buildQuickProviderProfile(selectedChoice),
      id: activeProfileId
    }
    const updatedProfile: ModelProviderProfileV1 = {
      ...baseProfile,
      ...(patch.apiKey !== undefined ? { apiKey: patch.apiKey } : {}),
      ...(patch.baseUrl !== undefined ? { baseUrl: patch.baseUrl } : {}),
      ...(patch.models !== undefined ? { models: patch.models } : {})
    }
    const nextProviders = existing
      ? currentProvider.providers.map((item) => item.id === activeProfileId ? updatedProfile : item)
      : [...currentProvider.providers, updatedProfile]
    updateForm({
      provider: {
        providers: nextProviders
      },
      agents: {
        kun: {
          providerId: activeProfileId,
          ...(patch.models?.[0] ? { model: patch.models[0] } : {})
        }
      }
    })
  }

  const handleThemeChange = (theme: ThemePref) => {
    if (!formRef.current) return
    updateForm({ theme })
    applyTheme(theme)
  }

  const handleCloseRef = useRef<() => Promise<void>>(async () => {})

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || saving) return
      event.preventDefault()
      if (!formRef.current) {
        closeInitialSetup()
        return
      }
      void handleCloseRef.current()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [closeInitialSetup, saving])

  const isCurrentSelectionConfigured = (current: AppSettingsV1): boolean => {
    const currentProvider = getModelProviderSettings(current)
    const currentKun = getManagedRuntimeSettings(current)
    const targetId = currentKun.providerId?.trim() || DEFAULT_MODEL_PROVIDER_ID
    const targetProfile = currentProvider.providers.find((item) => item.id === targetId)
    if (isProviderConfigured(targetProfile)) return true
    return Boolean(getActiveAgentApiKey(current).trim())
  }

  const handleClose = async () => {
    const current = formRef.current ?? form
    const shouldOpenOfflineWrite = !isPreview && Boolean(current && !isCurrentSelectionConfigured(current))
    setError(null)
    if (isPreview || !current) {
      closeInitialSetup()
      void reloadUiSettings()
      return
    }

    setSaving(true)
    try {
      const next = await rendererRuntimeClient.setSettings(initialSetupSettingsPatch(current))
      setCurrentForm(next)
      await applyI18n(next.locale)
      closeInitialSetup()
      void reloadUiSettings()
      void probeRuntime('background')
      if (shouldOpenOfflineWrite) void openWrite()
    } catch (e) {
      setError(describeRuntimeError(e, t('firstRunSaveSettingsFailed')))
    } finally {
      setSaving(false)
    }
  }

  handleCloseRef.current = handleClose

  const handleOpenOfficialApiPage = () => {
    if (!apiKeyUrl || typeof window.workwise?.openExternal !== 'function') return
    void window.workwise.openExternal(apiKeyUrl).catch(() => undefined)
  }

  const handleTestConnection = async (): Promise<void> => {
    const current = formRef.current
    if (!current) return
    const baseUrl = activeBaseUrlValue.trim()
    const apiKey = activeApiKeyValue.trim()
    const locale = current.locale
    if (!baseUrl) {
      setConnectionStatus({
        ok: false,
        message: locale === 'en' ? 'Please enter a Base URL first.' : '请先填写服务地址（Base URL）。'
      })
      return
    }
    if (!apiKey && !isLocalProviderWithoutKey({ id: activeProfileId, baseUrl })) {
      setConnectionStatus({
        ok: false,
        message: locale === 'en' ? 'Please enter an API key first.' : '请先填写 API Key 再测试连接。'
      })
      return
    }
    const tester = getProviderConnectionTester()
    if (!tester) {
      setConnectionStatus({
        ok: false,
        message: locale === 'en'
          ? 'Connection test is unavailable in this build.'
          : '当前环境暂不支持连接检测。'
      })
      return
    }
    setTestingConnection(true)
    setConnectionStatus(null)
    setError(null)
    try {
      const result = await tester({
        baseUrl,
        apiKey: apiKey || undefined,
        model: activeProfile?.models?.[0] || selectedChoice.defaultModels[0],
        apiFormat: activeProfile?.endpointFormat ?? selectedChoice.endpointFormat,
        timeoutMs: 12_000
      })
      if (result.ok && Array.isArray(result.models) && result.models.length > 0 && (!activeProfile?.models?.length)) {
        updateActiveProviderFields({ models: result.models })
      }
      setConnectionStatus({
        ok: result.ok,
        message: formatProviderConnectionMessage(result, locale)
      })
    } catch (err) {
      setConnectionStatus({
        ok: false,
        message: err instanceof Error ? err.message : String(err)
      })
    } finally {
      setTestingConnection(false)
    }
  }

  const handleSave = async () => {
    const current = formRef.current
    if (!current) return
    if (!isCurrentSelectionConfigured(current)) {
      setError({ summary: t('firstRunApiKeyValidation') })
      return
    }
    setSaving(true)
    setError(null)
    try {
      const next = await rendererRuntimeClient.setSettings(initialSetupSettingsPatch(current))
      setCurrentForm(next)
      await applyI18n(next.locale)
      void reloadUiSettings()
      void probeRuntime('background')
      closeInitialSetup()
    } catch (e) {
      setError(describeRuntimeError(e, t('firstRunSaveSettingsFailed')))
    } finally {
      setSaving(false)
    }
  }

  if (!form) {
    return (
      <div className="ds-no-drag fixed inset-0 z-50 grid place-items-center bg-slate-950/50 p-4 backdrop-blur-md dark:bg-black/70">
        <div className="rounded-xl border border-ds-border bg-ds-card/95 px-5 py-4 text-sm text-ds-muted shadow-panel backdrop-blur-xl">
          {error ? <><p role="alert">{error.summary}</p><TechnicalDetails detail={error.detail} /><button type="button" className="mt-3 rounded-md border border-ds-border px-3 py-1.5" onClick={closeInitialSetup}>{t('firstRunCloseAfterLoadFailure')}</button></> : t('loading')}
        </div>
      </div>
    )
  }

  const selectedTheme = form.theme
  const choiceButtonClass = (active: boolean): string =>
    [
      'flex min-h-10 min-w-0 items-center justify-center gap-2 rounded-xl border px-3 py-2 text-sm font-medium transition-all duration-200 sm:min-h-11 sm:px-4',
      active
        ? 'border-[#1388ff] bg-[#1388ff]/[0.07] text-[#1377df] shadow-[0_0_0_1px_rgba(19,136,255,0.12),0_8px_18px_rgba(19,136,255,0.07)] dark:border-[#3aa0ff] dark:bg-[#3aa0ff]/[0.12] dark:text-[#88c8ff]'
        : 'border-slate-300/80 bg-white/72 text-slate-600 hover:border-slate-400/80 hover:bg-white dark:border-white/10 dark:bg-white/[0.035] dark:text-slate-300 dark:hover:border-white/16 dark:hover:bg-white/[0.055]'
    ].join(' ')
  const fieldClass =
    'w-full rounded-xl border border-slate-300/75 bg-white/88 px-4 py-3 text-[15px] text-slate-800 shadow-[inset_0_1px_0_rgba(255,255,255,0.72)] outline-none transition focus:border-[#1388ff]/70 focus:ring-2 focus:ring-[#1388ff]/15 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-100 dark:shadow-none dark:focus:border-[#3aa0ff]/70 dark:focus:ring-[#3aa0ff]/15 dark:placeholder:text-slate-500'
  const labelClass = 'text-sm font-semibold text-slate-700 dark:text-slate-200'
  const localSelected = isLocalProviderWithoutKey({ id: activeProfileId, baseUrl: activeBaseUrlValue })
  return (
    <div className="ds-no-drag fixed inset-0 z-50 overflow-y-auto bg-[#eef2fb]/45 p-3 backdrop-blur-[18px] dark:bg-black/62 dark:backdrop-blur-[22px] sm:p-6">
      <div className="flex min-h-full items-center justify-center">
        <section
          role="dialog"
          aria-modal="true"
          aria-labelledby="initial-setup-title"
          className="flex h-[calc(100dvh-24px)] max-h-[calc(100dvh-24px)] w-full max-w-[640px] flex-col overflow-hidden rounded-2xl border border-white/75 bg-[rgba(255,255,255,0.94)] text-slate-900 shadow-[0_28px_86px_rgba(88,105,136,0.22)] backdrop-blur-2xl dark:border-white/10 dark:bg-[rgba(18,21,28,0.96)] dark:text-white dark:shadow-[0_28px_92px_rgba(0,0,0,0.55)] sm:h-auto sm:max-h-[calc(100dvh-48px)]"
        >
        <div className="shrink-0 border-b border-slate-200/72 bg-[linear-gradient(180deg,rgba(255,255,255,0.96),rgba(248,250,253,0.9))] px-5 py-4 dark:border-white/10 dark:bg-[linear-gradient(180deg,rgba(27,31,40,0.98),rgba(19,22,29,0.96))] sm:px-7 sm:py-6">
          <div className="flex items-start justify-between gap-3">
            <div className="inline-flex min-w-0 items-center gap-2 rounded-lg border border-[#1388ff]/22 bg-[#1388ff]/[0.06] px-3 py-1.5 text-[12.5px] font-semibold text-[#1377df] dark:border-[#3aa0ff]/22 dark:bg-[#3aa0ff]/[0.12] dark:text-[#88c8ff]">
              <Sparkles className="h-3.5 w-3.5" strokeWidth={1.9} />
              <span className="min-w-0 truncate">{t(isPreview ? 'firstRunPreviewBadge' : 'firstRunBadge')}</span>
            </div>
            <button
              type="button"
              onClick={() => { void handleClose() }}
              aria-label={t('firstRunClose')}
              title={t('firstRunClose')}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-slate-300/80 bg-white/72 text-slate-500 transition hover:border-slate-400 hover:text-slate-700 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-400 dark:hover:border-white/18 dark:hover:text-slate-200"
            >
              <X className="h-[18px] w-[18px]" strokeWidth={1.8} />
            </button>
          </div>
          <h1 id="initial-setup-title" className="mt-3 text-xl font-semibold leading-tight text-slate-900 dark:text-white sm:mt-4 sm:text-[22px]">
            {t('firstRunTitle')}
          </h1>
          <p className="mt-2.5 text-sm leading-6 text-slate-500 dark:text-slate-400 sm:text-[15px]">
            {t('firstRunSubtitle')}
          </p>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 sm:space-y-5 sm:px-7 sm:py-6">
          <div className="space-y-2.5 sm:space-y-3.5">
            <label className={labelClass}>
              {t('theme')}
            </label>
            <div className="grid grid-cols-1 gap-2 sm:gap-2.5 sm:grid-cols-3">
              {themeOptions.map(({ value, icon: Icon, labelKey }) => {
                const isActive = selectedTheme === value
                return (
                  <button
                    key={value}
                    type="button"
                    onClick={() => handleThemeChange(value)}
                    className={choiceButtonClass(isActive)}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span className="min-w-0 text-center leading-tight">{t(labelKey)}</span>
                  </button>
                )
              })}
            </div>
          </div>

          <div className="space-y-2.5 sm:space-y-3.5">
            <label className={labelClass}>
              {t('language')}
            </label>
            <div className="grid grid-cols-1 gap-2 sm:gap-2.5 min-[440px]:grid-cols-2">
              {(['en', 'zh'] as const).map((lang) => {
                const isActive = form.locale === lang
                return (
                  <button
                    key={lang}
                    type="button"
                    onClick={() => {
                      updateForm({ locale: lang })
                      void applyI18n(lang)
                    }}
                    className={choiceButtonClass(isActive)}
                  >
                    <span className="min-w-0 text-center leading-tight">{lang === 'en' ? 'English' : '简体中文'}</span>
                  </button>
                )
              })}
            </div>
          </div>

          <div className="space-y-2.5 sm:space-y-3">
            <label className={labelClass}>
              {t('firstRunProviderTitle', { defaultValue: '模型供应商' })}
            </label>
            <div className="flex flex-wrap gap-2">
              {QUICK_PROVIDER_CHOICES.map((choice) => {
                const isActive = selectedChoiceId === choice.id
                return (
                  <button
                    key={choice.id}
                    type="button"
                    aria-pressed={isActive}
                    onClick={() => selectQuickProvider(choice.id)}
                    className={`inline-flex min-h-9 items-center rounded-xl border px-3 py-1.5 text-[13px] font-medium transition ${
                      isActive
                        ? 'border-[#1388ff] bg-[#1388ff]/[0.08] text-[#1377df] shadow-[0_0_0_1px_rgba(19,136,255,0.12)] dark:border-[#3aa0ff] dark:bg-[#3aa0ff]/[0.14] dark:text-[#88c8ff]'
                        : 'border-slate-300/80 bg-white/72 text-slate-600 hover:border-slate-400/80 hover:bg-white dark:border-white/10 dark:bg-white/[0.035] dark:text-slate-300 dark:hover:border-white/16 dark:hover:bg-white/[0.055]'
                    }`}
                  >
                    {t(choice.labelKey, { defaultValue: choice.fallbackLabel })}
                  </button>
                )
              })}
            </div>
          </div>

          <div className="space-y-2.5 sm:space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className={labelClass}>
                {selectedChoiceId === 'deepseek' ? t('apiKey') : t('modelProviderApiKey', { defaultValue: 'API Key' })}
                {localSelected ? (
                  <span className="ml-2 text-xs font-normal text-slate-400 dark:text-slate-500">
                    ({t('modelProviderLocalKeyOptional', { defaultValue: '本地服务可留空' })})
                  </span>
                ) : null}
              </label>
              {apiKeyUrl ? (
                <button
                  type="button"
                  onClick={handleOpenOfficialApiPage}
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[12.5px] font-semibold text-[#1377df] transition hover:bg-[#1388ff]/[0.08] dark:text-[#88c8ff] dark:hover:bg-[#3aa0ff]/[0.14]"
                >
                  <span>{t('modelProviderGetApiKey', { defaultValue: '获取 API Key' })}</span>
                  <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.9} />
                </button>
              ) : null}
            </div>
            <div className="relative">
              <input
                type={showApiKey ? 'text' : 'password'}
                value={activeApiKeyValue}
                onChange={(e) => updateActiveProviderFields({ apiKey: e.target.value })}
                placeholder={selectedChoice.apiKeyPlaceholder}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                className={`${fieldClass} pr-12 font-mono placeholder:font-sans`}
              />
              <button
                type="button"
                onClick={() => setShowApiKey((v) => !v)}
                aria-label={t(showApiKey ? 'hideSecret' : 'showSecret')}
                title={t(showApiKey ? 'hideSecret' : 'showSecret')}
                aria-pressed={showApiKey}
                className="absolute right-3 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600 dark:text-slate-500 dark:hover:bg-white/[0.06] dark:hover:text-slate-300"
              >
                {showApiKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            {selectedChoiceId === 'deepseek' ? (
              <div className="grid gap-3 rounded-xl border border-slate-200/80 bg-slate-50/75 px-4 py-3 text-[13px] text-slate-500 dark:border-white/10 dark:bg-white/[0.035] dark:text-slate-400 min-[560px]:grid-cols-[1fr_auto] min-[560px]:items-center">
                <p className="min-w-0 leading-6">
                  {t('firstRunBuyApiHint')}
                </p>
                <button
                  type="button"
                  onClick={handleOpenOfficialApiPage}
                  className="inline-flex min-h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-[#1388ff]/24 bg-[#1388ff]/[0.06] px-3 py-1.5 text-[12.5px] font-semibold text-[#1377df] transition hover:bg-[#1388ff]/[0.1] dark:border-[#3aa0ff]/22 dark:bg-[#3aa0ff]/[0.12] dark:text-[#88c8ff] dark:hover:bg-[#3aa0ff]/[0.18]"
                >
                  <span className="min-w-0 text-center leading-tight">{t('firstRunBuyApiAction')}</span>
                  <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.9} />
                </button>
              </div>
            ) : null}
          </div>

          <div className="space-y-2.5 sm:space-y-3.5">
            <label className={labelClass}>
              {t('baseUrl')}
            </label>
            <input
              type="text"
              value={activeBaseUrlValue}
              onChange={(e) => updateActiveProviderFields({ baseUrl: e.target.value })}
              placeholder={selectedChoice.defaultBaseUrl}
              className={fieldClass}
            />
            <div className="flex flex-wrap items-center gap-2.5 pt-0.5">
              <button
                type="button"
                disabled={testingConnection || saving}
                onClick={() => void handleTestConnection()}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-slate-300/80 bg-white/80 px-3.5 py-1.5 text-[13px] font-medium text-slate-700 transition hover:border-slate-400 hover:bg-white disabled:cursor-not-allowed disabled:opacity-50 dark:border-white/12 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:border-white/20 dark:hover:bg-white/[0.08]"
              >
                {testingConnection ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.9} />
                ) : (
                  <PlugZap className="h-3.5 w-3.5" strokeWidth={1.9} />
                )}
                {testingConnection
                  ? t('modelProviderTesting', { defaultValue: '测试中…' })
                  : t('modelProviderTestConnection', { defaultValue: '测试连接' })}
              </button>
              {connectionStatus ? (
                <span
                  role="status"
                  className={`text-[12.5px] font-medium ${
                    connectionStatus.ok
                      ? 'text-emerald-700 dark:text-emerald-300'
                      : 'text-rose-600 dark:text-rose-300'
                  }`}
                >
                  {connectionStatus.message}
                </span>
              ) : null}
            </div>
          </div>
        </div>

        <div className="shrink-0 space-y-3 border-t border-slate-200/72 bg-white/70 px-5 pb-4 pt-3.5 dark:border-white/10 dark:bg-white/[0.025] sm:space-y-4 sm:px-7 sm:pb-6 sm:pt-4">
          {error && (
            <div className="rounded-xl border border-red-500/18 bg-red-500/[0.08] px-4 py-3 text-[13px] text-red-700 dark:border-red-500/20 dark:bg-red-500/[0.12] dark:text-red-200">
              {error.summary}
              <TechnicalDetails detail={error.detail} />
            </div>
          )}

          <div className="flex flex-col-reverse gap-3 sm:grid sm:grid-cols-[0.85fr_1fr]">
            <button
              type="button"
              disabled={saving}
              onClick={() => { void handleClose() }}
              className="min-h-11 rounded-xl border border-slate-300/80 bg-white/75 px-4 py-2 text-[15px] font-semibold text-slate-700 transition hover:border-slate-400 hover:bg-white dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:border-white/16 dark:hover:bg-white/[0.06]"
            >
              {t(isPreview ? 'firstRunClose' : 'firstRunOffline')}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={handleSave}
              className="min-h-11 rounded-xl bg-[linear-gradient(180deg,#2392ff_0%,#0e7df0_100%)] px-4 py-2 text-[15px] font-semibold text-white shadow-[0_14px_30px_rgba(19,136,255,0.22)] transition hover:opacity-95 disabled:opacity-50 dark:bg-[linear-gradient(180deg,#2c9dff_0%,#1584f6_100%)] dark:shadow-[0_14px_30px_rgba(21,132,246,0.2)]"
            >
              {saving ? t('firstRunSaving') : t('firstRunSave')}
            </button>
          </div>

          <p className="text-center text-[12.5px] leading-6 text-slate-400 dark:text-slate-500">
            {t(isPreview ? 'firstRunPreviewHint' : 'firstRunChangeLater')}
          </p>
        </div>
        </section>
      </div>
    </div>
  )
}
