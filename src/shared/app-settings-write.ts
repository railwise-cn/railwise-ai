import {
  DEFAULT_WRITE_INLINE_COMPLETION_BASE_URL,
  DEFAULT_WRITE_INLINE_COMPLETION_DEBOUNCE_MS,
  DEFAULT_WRITE_INLINE_COMPLETION_MAX_TOKENS,
  DEFAULT_WRITE_INLINE_COMPLETION_MIN_ACCEPT_SCORE,
  DEFAULT_WRITE_INLINE_COMPLETION_MODEL,
  DEFAULT_WRITE_INLINE_LONG_COMPLETION_DEBOUNCE_MS,
  DEFAULT_WRITE_INLINE_LONG_COMPLETION_MAX_TOKENS,
  DEFAULT_WRITE_INLINE_LONG_COMPLETION_MIN_ACCEPT_SCORE,
  DEFAULT_WRITE_KNOWLEDGE_API_BASE_URL,
  DEFAULT_WRITE_KNOWLEDGE_PUBLIC_BASE_URL,
  LEGACY_WRITE_KNOWLEDGE_API_BASE_URL,
  DEFAULT_WRITE_WORKSPACE_ROOT,
  DEFAULT_MODEL_ENDPOINT_FORMAT,
  DEFAULT_MODEL_PROVIDER_ID,
  type AppSettingsV1,
  type ModelEndpointFormat,
  type ModelProviderProfileV1,
  type WriteInlineCompletionSettingsV1,
  type WriteKnowledgeBaseSettingsV1,
  type WriteSettingsPatchV1,
  type WriteSettingsV1
} from './app-settings-types'
import { getActiveAgentApiKey, getManagedRuntimeSettings } from './app-settings-runtime'
import {
  getModelProviderProfile,
  resolveProviderModelId,
  resolveManagedRuntimeSettings,
  resolveModelProviderBaseUrl
} from './app-settings-provider'
import { compactStrings } from './app-settings-normalizers'
import {
  BUILTIN_TEMPLATE_IDS,
  MAX_USER_EXPORT_TEMPLATES,
  normalizeExportTemplate,
  type ExportStyleTemplate
} from './write-export-templates'

export function defaultWriteSettings(): WriteSettingsV1 {
  return {
    defaultWorkspaceRoot: DEFAULT_WRITE_WORKSPACE_ROOT,
    activeWorkspaceRoot: DEFAULT_WRITE_WORKSPACE_ROOT,
    workspaces: [DEFAULT_WRITE_WORKSPACE_ROOT],
    inlineCompletion: {
      enabled: true,
      retrievalEnabled: true,
      longCompletionEnabled: true,
      inheritProvider: true,
      providerId: '',
      apiKey: '',
      baseUrl: '',
      inheritModel: true,
      model: DEFAULT_WRITE_INLINE_COMPLETION_MODEL,
      debounceMs: DEFAULT_WRITE_INLINE_COMPLETION_DEBOUNCE_MS,
      longDebounceMs: DEFAULT_WRITE_INLINE_LONG_COMPLETION_DEBOUNCE_MS,
      minAcceptScore: DEFAULT_WRITE_INLINE_COMPLETION_MIN_ACCEPT_SCORE,
      longMinAcceptScore: DEFAULT_WRITE_INLINE_LONG_COMPLETION_MIN_ACCEPT_SCORE,
      maxTokens: DEFAULT_WRITE_INLINE_COMPLETION_MAX_TOKENS,
      longMaxTokens: DEFAULT_WRITE_INLINE_LONG_COMPLETION_MAX_TOKENS
    },
    knowledgeBase: {
      enabled: true,
      mode: 'hybrid',
      apiBaseUrl: DEFAULT_WRITE_KNOWLEDGE_API_BASE_URL,
      publicBaseUrl: DEFAULT_WRITE_KNOWLEDGE_PUBLIC_BASE_URL
    },
    // 用户自定义导出模板：默认为空（内置 4 个模板运行时合并）
    exportTemplates: [],
    defaultExportTemplateId: ''
  }
}

/**
 * 归一化用户自定义导出模板列表。
 * - 过滤掉非法/空模板
 * - 排除内置 id（内置模板运行时合并，不存于用户列表）
 * - 每个模板用 normalizeExportTemplate 补全字段
 */
function normalizeExportTemplates(input: unknown): ExportStyleTemplate[] {
  if (!Array.isArray(input)) return []
  const result: ExportStyleTemplate[] = []
  const seenIds = new Set<string>()
  for (const raw of input.slice(0, MAX_USER_EXPORT_TEMPLATES)) {
    if (!raw || typeof raw !== 'object') continue
    const normalized = normalizeExportTemplate(raw as Partial<ExportStyleTemplate>)
    // 内置模板不存入用户列表（运行时合并）
    if (BUILTIN_TEMPLATE_IDS.has(normalized.id)) continue
    if (seenIds.has(normalized.id)) continue
    // 用户自定义模板强制 builtin = false
    normalized.builtin = false
    seenIds.add(normalized.id)
    result.push(normalized)
  }
  return result
}

function normalizeWriteKnowledgeBaseSettings(
  input: Partial<WriteKnowledgeBaseSettingsV1> | undefined
): WriteKnowledgeBaseSettingsV1 {
  const defaults = defaultWriteSettings().knowledgeBase
  const rawApiBase = typeof input?.apiBaseUrl === 'string' && input.apiBaseUrl.trim()
    ? input.apiBaseUrl.trim().replace(/\/+$/, '')
    : ''
  const apiBaseUrl = !rawApiBase || rawApiBase.toLowerCase() === LEGACY_WRITE_KNOWLEDGE_API_BASE_URL
    ? defaults.apiBaseUrl
    : rawApiBase
  return {
    enabled: input?.enabled !== false,
    mode: 'hybrid',
    apiBaseUrl,
    publicBaseUrl: typeof input?.publicBaseUrl === 'string' && input.publicBaseUrl.trim()
      ? input.publicBaseUrl.trim().replace(/\/+$/, '')
      : defaults.publicBaseUrl
  }
}

function normalizeWriteInlineCompletionSettings(
  input: Partial<WriteInlineCompletionSettingsV1> | undefined
): WriteInlineCompletionSettingsV1 {
  const defaults = defaultWriteSettings().inlineCompletion
  const debounceMs = Number(input?.debounceMs)
  const longDebounceMs = Number(input?.longDebounceMs)
  const minAcceptScore = Number(input?.minAcceptScore)
  const longMinAcceptScore = Number(input?.longMinAcceptScore)
  const maxTokens = Number(input?.maxTokens)
  const longMaxTokens = Number(input?.longMaxTokens)
  const model = normalizeWriteInlineCompletionModel(input?.model)
  return {
    enabled: input?.enabled !== false,
    retrievalEnabled: input?.retrievalEnabled !== false,
    longCompletionEnabled: input?.longCompletionEnabled !== false,
    inheritProvider: shouldInheritWriteInlineCompletionProvider(input),
    providerId: typeof input?.providerId === 'string' ? input.providerId.trim() : defaults.providerId,
    apiKey: typeof input?.apiKey === 'string' ? input.apiKey.trim() : defaults.apiKey,
    baseUrl: typeof input?.baseUrl === 'string' ? input.baseUrl.trim() : defaults.baseUrl,
    inheritModel: shouldInheritWriteInlineCompletionModel(input),
    model,
    debounceMs:
      Number.isFinite(debounceMs)
        ? Math.max(150, Math.min(5_000, Math.round(debounceMs)))
        : defaults.debounceMs,
    longDebounceMs:
      Number.isFinite(longDebounceMs)
        ? Math.max(1_000, Math.min(15_000, Math.round(longDebounceMs)))
        : defaults.longDebounceMs,
    minAcceptScore:
      Number.isFinite(minAcceptScore)
        ? Math.max(0.1, Math.min(0.95, minAcceptScore))
        : defaults.minAcceptScore,
    longMinAcceptScore:
      Number.isFinite(longMinAcceptScore)
        ? Math.max(0.1, Math.min(0.95, longMinAcceptScore))
        : defaults.longMinAcceptScore,
    maxTokens:
      Number.isFinite(maxTokens)
        ? Math.max(16, Math.min(512, Math.round(maxTokens)))
        : defaults.maxTokens,
    longMaxTokens:
      Number.isFinite(longMaxTokens)
        ? Math.max(64, Math.min(1_024, Math.round(longMaxTokens)))
        : defaults.longMaxTokens
  }
}

export function shouldInheritWriteInlineCompletionProvider(
  input: Partial<Pick<WriteInlineCompletionSettingsV1, 'inheritProvider' | 'providerId'>> | undefined
): boolean {
  if (typeof input?.inheritProvider === 'boolean') return input.inheritProvider
  const providerId = typeof input?.providerId === 'string' ? input.providerId.trim() : ''
  return !providerId
}

export function normalizeWriteInlineCompletionModel(value: unknown): string {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  if (!trimmed || trimmed === 'auto') return DEFAULT_WRITE_INLINE_COMPLETION_MODEL
  return trimmed
}

export function shouldInheritWriteInlineCompletionModel(
  input: Partial<Pick<WriteInlineCompletionSettingsV1, 'inheritModel' | 'model'>> | undefined
): boolean {
  if (typeof input?.inheritModel === 'boolean') return input.inheritModel
  const trimmed = typeof input?.model === 'string' ? input.model.trim() : ''
  // Older settings omitted inheritModel when using the then-default Flash id.
  return !trimmed || trimmed === DEFAULT_WRITE_INLINE_COMPLETION_MODEL || trimmed === 'deepseek-v4-flash'
}

function getNormalizedWriteInlineCompletionSettings(settings: AppSettingsV1): WriteInlineCompletionSettingsV1 {
  return normalizeWriteSettings(
    (settings as { write?: WriteSettingsPatchV1 }).write
  ).inlineCompletion
}

export function resolveWriteInlineCompletionBaseUrl(settings: AppSettingsV1): string {
  const configured = getNormalizedWriteInlineCompletionSettings(settings).baseUrl.trim()
  if (configured && configured !== DEFAULT_WRITE_INLINE_COMPLETION_BASE_URL) {
    return configured
  }
  return resolveWriteInlineCompletionProviderProfile(settings).baseUrl.trim() || resolveModelProviderBaseUrl(settings)
}

export function resolveWriteInlineCompletionApiKey(settings: AppSettingsV1): string {
  const inlineCompletion = getNormalizedWriteInlineCompletionSettings(settings)
  const configured = inlineCompletion.apiKey.trim()
  if (configured) return configured
  const provider = resolveWriteInlineCompletionProviderProfile(settings)
  return provider.apiKey.trim() || (inlineCompletion.inheritProvider ? getActiveAgentApiKey(settings) : '')
}

export function resolveWriteInlineCompletionEndpointFormat(settings: AppSettingsV1): ModelEndpointFormat {
  return resolveWriteInlineCompletionProviderProfile(settings).endpointFormat ?? DEFAULT_MODEL_ENDPOINT_FORMAT
}

export function resolveWriteInlineCompletionProviderId(settings: AppSettingsV1): string {
  const inlineCompletion = getNormalizedWriteInlineCompletionSettings(settings)
  if (!inlineCompletion.inheritProvider && inlineCompletion.providerId.trim()) {
    return inlineCompletion.providerId.trim()
  }
  return getManagedRuntimeSettings(settings).providerId?.trim() || DEFAULT_MODEL_PROVIDER_ID
}

export function resolveWriteInlineCompletionProviderProfile(settings: AppSettingsV1): ModelProviderProfileV1 {
  return getModelProviderProfile(settings, resolveWriteInlineCompletionProviderId(settings))
}

export function resolveWriteInlineCompletionModel(
  settings: AppSettingsV1,
  requestedModel?: string | null
): string {
  const resolveModel = (model: string): string => resolveProviderModelId(
    {
      ...resolveWriteInlineCompletionProviderProfile(settings),
      baseUrl: resolveWriteInlineCompletionBaseUrl(settings)
    },
    normalizeWriteInlineCompletionModel(model)
  )
  const requested = typeof requestedModel === 'string' ? requestedModel.trim() : ''
  if (requested) return resolveModel(requested)
  const configuredSettings = getNormalizedWriteInlineCompletionSettings(settings)
  const configured = configuredSettings.model.trim()
  if (!configuredSettings.inheritModel) {
    return resolveModel(configured)
  }
  if (!configuredSettings.inheritProvider && configuredSettings.providerId.trim()) {
    const providerModel = resolveWriteInlineCompletionProviderProfile(settings).models[0]?.trim()
    if (providerModel) return resolveModel(providerModel)
  }
  const runtimeModel = resolveManagedRuntimeSettings(settings).model?.trim() ?? ''
  if (runtimeModel) return runtimeModel
  return resolveModel(configured)
}

export function normalizeWriteSettings(input: WriteSettingsPatchV1 | undefined): WriteSettingsV1 {
  const defaults = defaultWriteSettings()
  const source = input ?? {}
  const defaultWorkspaceRoot =
    typeof source.defaultWorkspaceRoot === 'string' && source.defaultWorkspaceRoot.trim()
      ? source.defaultWorkspaceRoot.trim()
      : defaults.defaultWorkspaceRoot
  const activeWorkspaceRoot =
    typeof source.activeWorkspaceRoot === 'string' && source.activeWorkspaceRoot.trim()
      ? source.activeWorkspaceRoot.trim()
      : defaultWorkspaceRoot
  const workspaces = compactStrings([
    defaultWorkspaceRoot,
    activeWorkspaceRoot,
    ...(Array.isArray(source.workspaces) ? source.workspaces : [])
  ])
  return {
    defaultWorkspaceRoot,
    activeWorkspaceRoot,
    workspaces: workspaces.length > 0 ? workspaces : [defaultWorkspaceRoot],
    inlineCompletion: normalizeWriteInlineCompletionSettings(source.inlineCompletion),
    knowledgeBase: normalizeWriteKnowledgeBaseSettings(source.knowledgeBase),
    exportTemplates: normalizeExportTemplates(source.exportTemplates),
    defaultExportTemplateId:
      typeof source.defaultExportTemplateId === 'string' && source.defaultExportTemplateId.trim()
        ? source.defaultExportTemplateId.trim()
        : ''
  }
}

export function mergeWriteSettings(
  current: WriteSettingsV1,
  patch: WriteSettingsPatchV1 | undefined
): WriteSettingsV1 {
  const inlinePatch = patch?.inlineCompletion ?? {}
  const knowledgeBasePatch = patch?.knowledgeBase ?? {}
  const nextInlineCompletion: Partial<WriteInlineCompletionSettingsV1> = {
    ...current.inlineCompletion,
    ...inlinePatch
  }

  if ('model' in inlinePatch && !('inheritModel' in inlinePatch)) {
    delete (nextInlineCompletion as { inheritModel?: boolean }).inheritModel
  }
  if ('providerId' in inlinePatch && !('inheritProvider' in inlinePatch)) {
    delete (nextInlineCompletion as { inheritProvider?: boolean }).inheritProvider
  }

  return normalizeWriteSettings({
    ...current,
    ...(patch ?? {}),
    inlineCompletion: nextInlineCompletion,
    knowledgeBase: {
      ...current.knowledgeBase,
      ...knowledgeBasePatch
    }
  })
}
