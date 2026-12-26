import {
  DEFAULT_AGNES_BASE_URL,
  DEFAULT_AGNES_IMAGE_MODEL,
  DEFAULT_AGNES_PROVIDER_ID,
  DEFAULT_AGNES_TEXT_MODEL,
  DEFAULT_DEEPSEEK_BASE_URL,
  DEFAULT_IMAGE_GENERATION_PROTOCOL,
  DEFAULT_MODEL_ENDPOINT_FORMAT,
  DEFAULT_MODEL_PROVIDER_ID,
  DEFAULT_MANAGED_RUNTIME_MODEL,
  CUSTOM_IMAGE_GENERATION_PROVIDER_ID,
  FALLBACK_AGNES_IMAGE_MODEL,
  type AppSettingsV1,
  type ImageGenerationProtocol,
  type KunImageGenerationSettingsV1,
  type KunRuntimeSettingsV1,
  type ModelProviderImageCapabilityPatchV1,
  type ModelProviderImageCapabilityV1,
  type ModelProviderProfilePatchV1,
  type ModelProviderProfileV1,
  type ModelProviderSettingsPatchV1,
  type ModelProviderSettingsV1
} from './app-settings-types'
import { normalizeModelEndpointFormat } from '../../kun/src/contracts/model-endpoint-format.js'
import { getKunRuntimeSettings } from './app-settings-runtime'
import { normalizeDeepseekBaseUrl } from './app-settings-normalizers'
import { DEFAULT_COMPOSER_MODEL_IDS } from './default-composer-models'
import { getModelProviderPreset } from './model-provider-presets'

const DEFAULT_MODEL_PROVIDER_NAME = 'DeepSeek'
const DEFAULT_AGNES_PROVIDER_NAME = 'Agnes AI'
export const DEFAULT_MINIMAX_IMAGE_PROVIDER_ID = 'minimax'
export const DEFAULT_MINIMAX_IMAGE_BASE_URL = 'https://api.minimaxi.com'
export const DEFAULT_MINIMAX_IMAGE_MODEL = 'image-01'
export const DEFAULT_VOLCENGINE_IMAGE_PROVIDER_ID = 'volcengine'
export const DEFAULT_VOLCENGINE_IMAGE_BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3'
export const DEFAULT_VOLCENGINE_IMAGE_MODEL = 'doubao-seedream-5-0-pro-260628'
export const DEFAULT_DASHSCOPE_IMAGE_PROVIDER_ID = 'dashscope'
export const DEFAULT_DASHSCOPE_IMAGE_BASE_URL = 'https://dashscope.aliyuncs.com'
export const DEFAULT_DASHSCOPE_IMAGE_MODEL = 'qwen-image-3.0'
export const DEFAULT_GEMINI_IMAGE_PROVIDER_ID = 'gemini'
export const DEFAULT_GEMINI_IMAGE_BASE_URL = 'https://generativelanguage.googleapis.com'
export const DEFAULT_GEMINI_IMAGE_MODEL = 'gemini-3-pro-image-preview'
export const DEFAULT_RECOMMENDED_IMAGE_PROVIDER_ID = DEFAULT_VOLCENGINE_IMAGE_PROVIDER_ID

export function getImageGenerationProtocolDefaults(protocol: ImageGenerationProtocol): {
  baseUrl: string
  model: string
} {
  switch (protocol) {
    case 'minimax-image':
      return { baseUrl: DEFAULT_MINIMAX_IMAGE_BASE_URL, model: DEFAULT_MINIMAX_IMAGE_MODEL }
    case 'dashscope-image':
      return { baseUrl: DEFAULT_DASHSCOPE_IMAGE_BASE_URL, model: DEFAULT_DASHSCOPE_IMAGE_MODEL }
    case 'gemini-image':
      return { baseUrl: DEFAULT_GEMINI_IMAGE_BASE_URL, model: DEFAULT_GEMINI_IMAGE_MODEL }
    default:
      return { baseUrl: '', model: '' }
  }
}

export type NormalizeModelProviderSettingsOptions = {
  referencedProviderIds?: Iterable<string | null | undefined>
}

export function defaultModelProviderSettings(): ModelProviderSettingsV1 {
  const defaultProvider = defaultModelProviderProfile('', DEFAULT_DEEPSEEK_BASE_URL)
  return {
    apiKey: defaultProvider.apiKey,
    baseUrl: defaultProvider.baseUrl,
    providers: [defaultProvider]
  }
}

export function collectReferencedModelProviderIds(source: {
  agents?: {
    kun?: {
      providerId?: unknown
      imageGeneration?: { providerId?: unknown }
    }
  }
  write?: {
    inlineCompletion?: { providerId?: unknown }
  }
} | undefined): string[] {
  const ids = [
    source?.agents?.kun?.providerId,
    source?.agents?.kun?.imageGeneration?.providerId,
    source?.write?.inlineCompletion?.providerId
  ]
  const normalized = new Set<string>()
  for (const id of ids) {
    const clean = normalizeModelProviderId(id)
    if (clean) normalized.add(clean)
  }
  return [...normalized]
}

export function normalizeModelProviderSettings(
  input: ModelProviderSettingsPatchV1 | undefined,
  options?: NormalizeModelProviderSettingsOptions
): ModelProviderSettingsV1 {
  const defaults = defaultModelProviderSettings()
  const apiKey = typeof input?.apiKey === 'string' ? input.apiKey.trim() : defaults.apiKey
  const baseUrl =
    typeof input?.baseUrl === 'string' && input.baseUrl.trim()
      ? normalizeDeepseekBaseUrl(input.baseUrl)
      : defaults.baseUrl
  const rawProviders = Array.isArray(input?.providers) ? input.providers : []
  const referencedIds = new Set<string>()
  if (options?.referencedProviderIds) {
    for (const id of options.referencedProviderIds) {
      const normalized = normalizeModelProviderId(id)
      if (normalized) referencedIds.add(normalized)
    }
  }
  const providersById = new Map<string, ModelProviderProfileV1>()
  const defaultProvider = defaultModelProviderProfile(apiKey, baseUrl)
  for (const builtInProvider of defaults.providers) {
    providersById.set(
      builtInProvider.id,
      builtInProvider.id === DEFAULT_MODEL_PROVIDER_ID ? defaultProvider : builtInProvider
    )
  }
  for (const rawProvider of rawProviders) {
    const rawId = normalizeModelProviderId(rawProvider?.id)
    if (rawId === DEFAULT_AGNES_PROVIDER_ID && isUntouchedAgnesProvider(rawProvider, referencedIds)) {
      continue
    }
    const fallback =
      providersById.get(rawId) ??
      (rawId === DEFAULT_AGNES_PROVIDER_ID ? legacyAgnesProviderFallback() : undefined)
    const provider = normalizeModelProviderProfile(rawProvider, fallback)
    if (!provider) continue
    providersById.set(provider.id, provider.id === DEFAULT_MODEL_PROVIDER_ID
      ? {
          ...defaultProvider,
          ...provider,
          apiKey,
          baseUrl
        }
      : provider)
  }
  const providers = [...providersById.values()]
  return {
    apiKey,
    baseUrl,
    providers
  }
}

export function mergeModelProviderSettings(
  current: ModelProviderSettingsV1,
  patch: ModelProviderSettingsPatchV1 | undefined,
  options?: NormalizeModelProviderSettingsOptions
): ModelProviderSettingsV1 {
  return normalizeModelProviderSettings({
    ...current,
    ...(patch ?? {})
  }, options)
}

export function getModelProviderSettings(settings: AppSettingsV1): ModelProviderSettingsV1 {
  return normalizeModelProviderSettings(
    (settings as { provider?: ModelProviderSettingsPatchV1 }).provider,
    { referencedProviderIds: collectReferencedModelProviderIds(settings) }
  )
}

export function modelProviderSettingsPatch(
  provider: ModelProviderSettingsPatchV1 | undefined
): ModelProviderSettingsPatchV1 {
  return provider ? { ...provider } : {}
}

export function resolveModelProviderApiKey(settings: AppSettingsV1): string {
  return getDefaultModelProviderProfile(settings).apiKey.trim()
}

export function resolveModelProviderBaseUrl(settings: AppSettingsV1): string {
  return normalizeDeepseekBaseUrl(getDefaultModelProviderProfile(settings).baseUrl)
}

export function getDefaultModelProviderProfile(settings: AppSettingsV1): ModelProviderProfileV1 {
  return getModelProviderProfile(settings, DEFAULT_MODEL_PROVIDER_ID)
}

export function getModelProviderProfile(
  settings: AppSettingsV1,
  providerId: string | undefined
): ModelProviderProfileV1 {
  const provider = getModelProviderSettings(settings)
  const id = normalizeModelProviderId(providerId || DEFAULT_MODEL_PROVIDER_ID)
  return provider.providers.find((profile) => profile.id === id) ?? provider.providers[0] ?? defaultModelProviderProfile(provider.apiKey, provider.baseUrl)
}

export function listModelProviderModelIds(settings: AppSettingsV1): string[] {
  const ids = new Set<string>()
  for (const provider of getModelProviderSettings(settings).providers) {
    for (const model of provider.models) {
      const trimmed = model.trim()
      if (trimmed) ids.add(trimmed)
    }
  }
  return [...ids].sort((a, b) => a.localeCompare(b))
}

export function listImageGenerationProviderProfiles(settings: AppSettingsV1): ModelProviderProfileV1[] {
  return getModelProviderSettings(settings).providers.filter((provider) => Boolean(provider.image))
}

export function resolveKunImageGenerationSettings(settings: AppSettingsV1): KunImageGenerationSettingsV1 {
  const runtime = getKunRuntimeSettings(settings)
  const imageGeneration = runtime.imageGeneration
  const providerId = normalizeModelProviderId(imageGeneration.providerId)
  if (!providerId || providerId === CUSTOM_IMAGE_GENERATION_PROVIDER_ID) {
    const protocol = normalizeImageGenerationProtocol(imageGeneration.protocol)
    const protocolDefaults = getImageGenerationProtocolDefaults(protocol)
    if (protocolDefaults.baseUrl || protocolDefaults.model) {
      return {
        ...imageGeneration,
        providerId,
        protocol,
        baseUrl: imageGeneration.baseUrl.trim() || protocolDefaults.baseUrl,
        model: imageGeneration.model.trim() || protocolDefaults.model
      }
    }
    return {
      ...imageGeneration,
      providerId,
      protocol
    }
  }
  const provider = getModelProviderSettings(settings).providers.find((profile) => profile.id === providerId)
  const preset = getModelProviderPreset(providerId)
  const image = provider?.image ?? preset?.image
  if (!image) {
    return {
      ...imageGeneration,
      providerId,
      protocol: normalizeImageGenerationProtocol(imageGeneration.protocol)
    }
  }
  const defaultPresetModel = preset?.image?.models[0] ?? ''
  const preferredDefaultModel =
    defaultPresetModel && image.models.includes(defaultPresetModel)
      ? defaultPresetModel
      : (image.models[0] ?? '')
  return {
    ...imageGeneration,
    providerId: provider?.id ?? preset?.id ?? providerId,
    protocol: image.protocol,
    baseUrl: imageGeneration.baseUrl.trim() || image.baseUrl,
    apiKey: imageGeneration.apiKey.trim() || provider?.apiKey.trim() || '',
    model: imageGeneration.model.trim() || preferredDefaultModel
  }
}

export function resolveKunRuntimeSettings(settings: AppSettingsV1): KunRuntimeSettingsV1 {
  const runtime = getKunRuntimeSettings(settings)
  const provider = getModelProviderProfile(settings, runtime.providerId)
  const runtimeApiKey = runtime.apiKey?.trim() ?? ''
  const runtimeBaseUrl = runtime.baseUrl?.trim() ?? ''
  const providerBaseUrl = provider.baseUrl.trim() || DEFAULT_DEEPSEEK_BASE_URL
  const baseUrl =
    runtimeBaseUrl && runtimeBaseUrl !== DEFAULT_DEEPSEEK_BASE_URL
      ? normalizeDeepseekBaseUrl(runtimeBaseUrl)
      : normalizeDeepseekBaseUrl(providerBaseUrl)

  return {
    ...runtime,
    apiKey: runtimeApiKey || provider.apiKey.trim(),
    baseUrl,
    endpointFormat: provider.endpointFormat,
    model: resolveProviderModelId({ ...provider, baseUrl }, runtime.model),
    imageGeneration: resolveKunImageGenerationSettings(settings)
  }
}

export const resolveManagedRuntimeSettings = resolveKunRuntimeSettings

export function resolveProviderModelId(provider: ModelProviderProfileV1, model: string): string {
  const trimmed = model.trim()
  if (!isOfficialDeepSeekBaseUrl(provider.baseUrl)) {
    return trimmed
  }
  const normalized = trimmed.toLowerCase()
  return normalized === 'deepseek-chat' || normalized === 'deepseek-reasoner'
    ? DEFAULT_MANAGED_RUNTIME_MODEL
    : trimmed
}

export function isOfficialDeepSeekBaseUrl(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl)
    return url.protocol === 'https:'
      && url.hostname.toLowerCase() === 'api.deepseek.com'
      && !url.username
      && !url.password
      && !url.port
  } catch {
    return false
  }
}

function defaultModelProviderProfile(apiKey: string, baseUrl: string): ModelProviderProfileV1 {
  return {
    id: DEFAULT_MODEL_PROVIDER_ID,
    name: DEFAULT_MODEL_PROVIDER_NAME,
    apiKey: apiKey.trim(),
    baseUrl: normalizeDeepseekBaseUrl(baseUrl),
    endpointFormat: DEFAULT_MODEL_ENDPOINT_FORMAT,
    models: DEFAULT_COMPOSER_MODEL_IDS.filter((id) => id !== 'auto')
  }
}

function legacyAgnesProviderFallback(): ModelProviderProfileV1 {
  return {
    id: DEFAULT_AGNES_PROVIDER_ID,
    name: DEFAULT_AGNES_PROVIDER_NAME,
    apiKey: '',
    baseUrl: normalizeDeepseekBaseUrl(DEFAULT_AGNES_BASE_URL),
    endpointFormat: 'chat_completions',
    models: [DEFAULT_AGNES_TEXT_MODEL],
    image: {
      protocol: DEFAULT_IMAGE_GENERATION_PROTOCOL,
      baseUrl: normalizeDeepseekBaseUrl(DEFAULT_AGNES_BASE_URL),
      models: [DEFAULT_AGNES_IMAGE_MODEL, FALLBACK_AGNES_IMAGE_MODEL]
    }
  }
}

function isDefaultAgnesBaseUrl(value: string | undefined): boolean {
  const trimmed = typeof value === 'string' ? value.trim().replace(/\/+$/, '').toLowerCase() : ''
  if (!trimmed) return true
  return trimmed === DEFAULT_AGNES_BASE_URL.replace(/\/+$/, '').toLowerCase()
}

function hasCustomAgnesModels(models: unknown): boolean {
  const normalized = normalizeProviderModels(models)
  if (normalized.length === 0) return false
  return !(normalized.length === 1 && normalized[0] === DEFAULT_AGNES_TEXT_MODEL)
}

function hasCustomAgnesImageConfig(image: ModelProviderImageCapabilityPatchV1 | null | undefined): boolean {
  if (!image || typeof image !== 'object') return false
  if (image.protocol && image.protocol !== DEFAULT_IMAGE_GENERATION_PROTOCOL) return true
  if (typeof image.baseUrl === 'string' && image.baseUrl.trim() && !isDefaultAgnesBaseUrl(image.baseUrl)) {
    return true
  }
  if (Array.isArray(image.models)) {
    const normalized = normalizeProviderModels(image.models)
    const defaults = normalizeProviderModels([DEFAULT_AGNES_IMAGE_MODEL, FALLBACK_AGNES_IMAGE_MODEL])
    if (
      normalized.length > 0 &&
      (normalized.length !== defaults.length || normalized.some((id, index) => id !== defaults[index]))
    ) {
      return true
    }
  }
  return false
}

function isUntouchedAgnesProvider(
  rawProvider: ModelProviderProfilePatchV1 | undefined,
  referencedIds: ReadonlySet<string>
): boolean {
  if (normalizeModelProviderId(rawProvider?.id) !== DEFAULT_AGNES_PROVIDER_ID) return false
  if (referencedIds.has(DEFAULT_AGNES_PROVIDER_ID)) return false
  const apiKey = typeof rawProvider?.apiKey === 'string' ? rawProvider.apiKey.trim() : ''
  if (apiKey.length > 0) return false
  if (!isDefaultAgnesBaseUrl(rawProvider?.baseUrl)) return false
  if (hasCustomAgnesModels(rawProvider?.models)) return false
  if (hasCustomAgnesImageConfig(rawProvider?.image)) return false
  return true
}

function normalizeModelProviderProfile(
  input: ModelProviderProfilePatchV1 | undefined,
  fallback?: ModelProviderProfileV1
): ModelProviderProfileV1 | null {
  const id = normalizeModelProviderId(input?.id)
  if (!id) return null
  const name = typeof input?.name === 'string' && input.name.trim()
    ? input.name.trim()
    : fallback?.name ?? id
  const baseUrl =
    typeof input?.baseUrl === 'string' && input.baseUrl.trim()
      ? normalizeDeepseekBaseUrl(input.baseUrl)
      : fallback?.baseUrl ?? DEFAULT_DEEPSEEK_BASE_URL
  const models = Array.isArray(input?.models)
    ? normalizeProviderModels(input.models)
    : (fallback?.models ?? [])
  const image = input && 'image' in input
    ? normalizeModelProviderImageCapability(input.image)
    : fallback?.image
  return {
    id,
    name,
    apiKey: typeof input?.apiKey === 'string' ? input.apiKey.trim() : fallback?.apiKey ?? '',
    baseUrl,
    endpointFormat: normalizeModelEndpointFormat(input?.endpointFormat ?? fallback?.endpointFormat),
    models,
    ...(image ? { image } : {})
  }
}

function normalizeModelProviderImageCapability(
  input: ModelProviderImageCapabilityPatchV1 | null | undefined
): ModelProviderImageCapabilityV1 | undefined {
  if (!input || typeof input !== 'object') return undefined
  const baseUrl = typeof input.baseUrl === 'string' && input.baseUrl.trim()
    ? normalizeDeepseekBaseUrl(input.baseUrl)
    : ''
  const models = normalizeProviderModels(input.models)
  if (!baseUrl && models.length === 0) return undefined
  return {
    protocol: normalizeImageGenerationProtocol(input.protocol),
    baseUrl,
    models
  }
}

export function normalizeImageGenerationProtocol(value: unknown): ImageGenerationProtocol {
  return value === 'minimax-image' || value === 'dashscope-image' || value === 'gemini-image'
    ? value
    : DEFAULT_IMAGE_GENERATION_PROTOCOL
}

function normalizeProviderModels(models: unknown): string[] {
  if (!Array.isArray(models)) return []
  const ids = new Set<string>()
  for (const model of models) {
    if (typeof model !== 'string') continue
    const trimmed = model.trim()
    if (trimmed) ids.add(trimmed)
  }
  return [...ids].sort((a, b) => a.localeCompare(b))
}

export function normalizeModelProviderId(value: unknown): string {
  return typeof value === 'string'
    ? value.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64)
    : ''
}
