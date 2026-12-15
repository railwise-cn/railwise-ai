import type {
  ModelCapabilityMetadata,
  ModelInputModality,
  ModelMessagePartSupport
} from '../contracts/capabilities.js'

export type ModelContextThresholds = {
  softThreshold: number
  hardThreshold: number
}

export type ModelContextCompactionProfileConfig = {
  softRatio?: number
  hardRatio?: number
  softThreshold?: number
  hardThreshold?: number
}

export type ModelContextProfile = ModelContextThresholds & {
  canonicalModel: string
  modelIds: readonly string[]
  contextWindowTokens: number
  maxOutputTokens?: number
  inputModalities: readonly ModelInputModality[]
  outputModalities: readonly ModelInputModality[]
  supportsToolCalling: boolean
  messageParts: readonly ModelMessagePartSupport[]
  /** True when explicitly configured via user/runtime modelProfiles or models.profiles. */
  isExplicitOverride?: boolean
}

export type ModelContextProfileConfig = {
  aliases?: readonly string[]
  contextWindowTokens?: number
  maxOutputTokens?: number
  contextCompaction?: ModelContextCompactionProfileConfig
  /** @deprecated Use contextCompaction.softRatio. */
  softRatio?: number
  /** @deprecated Use contextCompaction.hardRatio. */
  hardRatio?: number
  /** @deprecated Use contextCompaction.softThreshold. */
  softThreshold?: number
  /** @deprecated Use contextCompaction.hardThreshold. */
  hardThreshold?: number
  inputModalities?: readonly ModelInputModality[]
  outputModalities?: readonly ModelInputModality[]
  supportsToolCalling?: boolean
  messageParts?: readonly ModelMessagePartSupport[]
}

export type ModelConfig = {
  profiles?: Record<string, ModelContextProfileConfig>
}

export type ContextCompactionConfig = {
  defaultSoftThreshold?: number
  defaultHardThreshold?: number
  summaryMode?: 'heuristic' | 'model'
  summaryTimeoutMs?: number
  summaryMaxTokens?: number
  summaryInputMaxBytes?: number
  /**
   * @deprecated Model-specific context windows and compaction thresholds belong
   * in top-level models.profiles. This field is still read for compatibility.
   */
  modelProfiles?: Record<string, ModelContextProfileConfig>
}

export type ModelProfileConfigSource = {
  models?: ModelConfig
  contextCompaction?: ContextCompactionConfig
}

export const DEFAULT_CONTEXT_THRESHOLDS: ModelContextThresholds = {
  softThreshold: 16_000,
  hardThreshold: 24_000
}

const DEEPSEEK_V4_CONTEXT_WINDOW_TOKENS = 1_000_000
const DEEPSEEK_V4_MAX_OUTPUT_TOKENS = 384_000
const DEEPSEEK_V4_SOFT_THRESHOLD_RATIO = 0.82
const DEEPSEEK_V4_HARD_THRESHOLD_RATIO = 0.92
const DEFAULT_MODEL_INPUT_MODALITIES: readonly ModelInputModality[] = ['text']
const DEFAULT_MODEL_OUTPUT_MODALITIES: readonly ModelInputModality[] = ['text']
const DEFAULT_MODEL_MESSAGE_PARTS: readonly ModelMessagePartSupport[] = ['text']

export const MODEL_CONTEXT_PROFILES: readonly ModelContextProfile[] = [
  // DeepSeek-V4.1-Flash official API id & 1214 snapshot; text, vision, and native CUA.
  deepseekV4VisionProfile('deepseek-flash', ['deepseek-flash', 'deepseek-flash-1214']),
  deepseekV4Profile('deepseek-v4-pro', ['deepseek-v4-pro']),
  deepseekV4Profile('deepseek-v4-flash', [
    'deepseek-v4-flash',
    // Back-compat aliases currently routed by DeepSeek to v4-flash modes.
    'deepseek-chat',
    'deepseek-reasoner'
  ]),
  deepseekV4VisionProfile('deepseek-v4-flash-vision-exp')
]

function familyProfileForUnknownModel(normalized: string): ModelContextProfile | null {
  const shortName = normalized.includes('/') ? normalized.slice(normalized.lastIndexOf('/') + 1) : normalized
  const make = (
    canonicalModel: string,
    contextWindowTokens: number,
    maxOutputTokens: number,
    vision: boolean
  ): ModelContextProfile => ({
    canonicalModel,
    modelIds: [normalized],
    contextWindowTokens,
    maxOutputTokens,
    softThreshold: Math.floor(contextWindowTokens * 0.8),
    hardThreshold: Math.floor(contextWindowTokens * 0.9),
    inputModalities: vision ? ['text', 'image'] : ['text'],
    outputModalities: ['text'],
    supportsToolCalling: true,
    messageParts: vision ? ['text', 'image_url'] : ['text']
  })

  if (/^claude-(?:3|4|sonnet|opus|haiku)/.test(shortName)) {
    return make(shortName, 200_000, 16_384, true)
  }
  if (/^(?:gpt-4o|gpt-4\.1|gpt-5|o1|o3|o4)/.test(shortName)) {
    const windowTokens = /^(?:gpt-4\.1|gpt-5)/.test(shortName) ? 256_000 : 128_000
    return make(shortName, windowTokens, 16_384, true)
  }
  if (/^gemini-(?:1\.5|2|3)/.test(shortName)) {
    return make(shortName, 1_000_000, 65_536, true)
  }
  if (/^mimo(?:-|$)/.test(shortName)) {
    const vision = /(?:omni|vl|vision)/i.test(shortName)
    return make(shortName, 256_000, 32_768, vision)
  }
  if (/^(?:qwen|qwq|glm-4|glm-5|kimi|moonshot|minimax|doubao|step-)/.test(shortName)) {
    const vision = /(?:vl|vision|omni|4v)/i.test(shortName)
    return make(shortName, 128_000, 16_384, vision)
  }
  return null
}

export function resolveModelContextProfile(
  model: string | undefined,
  profiles: readonly ModelContextProfile[] = MODEL_CONTEXT_PROFILES
): ModelContextProfile | null {
  const normalized = normalizeModelId(model)
  if (!normalized) return null
  const exact = profiles.find((profile) =>
    profile.modelIds.some((modelId) => normalized === modelId || normalized.endsWith(`/${modelId}`))
  )
  if (exact) return exact
  return familyProfileForUnknownModel(normalized)
}

export function contextThresholdsForModel(
  model: string | undefined,
  fallback: ModelContextThresholds = DEFAULT_CONTEXT_THRESHOLDS,
  profiles: readonly ModelContextProfile[] = MODEL_CONTEXT_PROFILES,
  configuredDefaults?: Pick<ContextCompactionConfig, 'defaultSoftThreshold' | 'defaultHardThreshold'>
): ModelContextThresholds {
  const profile = resolveModelContextProfile(model, profiles)
  if (!profile) return fallback
  if (profile.isExplicitOverride) {
    return {
      softThreshold: profile.softThreshold,
      hardThreshold: profile.hardThreshold
    }
  }
  const softThreshold = configuredDefaults?.defaultSoftThreshold !== undefined
    ? Math.min(profile.softThreshold, configuredDefaults.defaultSoftThreshold)
    : profile.softThreshold
  const hardThreshold = Math.max(
    softThreshold,
    configuredDefaults?.defaultHardThreshold !== undefined
      ? Math.min(profile.hardThreshold, configuredDefaults.defaultHardThreshold)
      : profile.hardThreshold
  )
  return {
    softThreshold,
    hardThreshold
  }
}

export function modelCapabilitiesForModel(
  model: string | undefined,
  profiles: readonly ModelContextProfile[] = MODEL_CONTEXT_PROFILES
): ModelCapabilityMetadata {
  const profile = resolveModelContextProfile(model, profiles)
  return {
    id: model?.trim() || profile?.canonicalModel || 'auto',
    inputModalities: [...(profile?.inputModalities ?? DEFAULT_MODEL_INPUT_MODALITIES)],
    outputModalities: [...(profile?.outputModalities ?? DEFAULT_MODEL_OUTPUT_MODALITIES)],
    supportsToolCalling: profile?.supportsToolCalling ?? true,
    contextWindowTokens: profile?.contextWindowTokens,
    maxOutputTokens: profile?.maxOutputTokens,
    messageParts: [...(profile?.messageParts ?? DEFAULT_MODEL_MESSAGE_PARTS)]
  }
}

export function modelContextProfilesFromConfig(
  config?: ContextCompactionConfig | ModelConfig | ModelProfileConfigSource
): readonly ModelContextProfile[] {
  const byCanonical = new Map<string, ModelContextProfile>()
  for (const profile of MODEL_CONTEXT_PROFILES) {
    byCanonical.set(normalizeModelId(profile.canonicalModel), profile)
  }
  const profileGroups = modelProfileGroupsFromConfig(config)
  if (profileGroups.length === 0) return [...byCanonical.values()]
  for (const profiles of profileGroups) {
    for (const [modelId, rawProfile] of Object.entries(profiles)) {
      const canonicalModel = normalizeModelId(modelId)
      if (!canonicalModel) continue
      const current = byCanonical.get(canonicalModel)
      const next = mergeModelContextProfile(canonicalModel, current, rawProfile)
      byCanonical.set(canonicalModel, next)
    }
  }
  return [...byCanonical.values()]
}

function deepseekV4Profile(
  canonicalModel: string,
  modelIds: readonly string[]
): ModelContextProfile {
  return {
    canonicalModel,
    modelIds,
    contextWindowTokens: DEEPSEEK_V4_CONTEXT_WINDOW_TOKENS,
    maxOutputTokens: DEEPSEEK_V4_MAX_OUTPUT_TOKENS,
    softThreshold: Math.floor(DEEPSEEK_V4_CONTEXT_WINDOW_TOKENS * DEEPSEEK_V4_SOFT_THRESHOLD_RATIO),
    hardThreshold: Math.floor(DEEPSEEK_V4_CONTEXT_WINDOW_TOKENS * DEEPSEEK_V4_HARD_THRESHOLD_RATIO),
    inputModalities: DEFAULT_MODEL_INPUT_MODALITIES,
    outputModalities: DEFAULT_MODEL_OUTPUT_MODALITIES,
    supportsToolCalling: true,
    messageParts: DEFAULT_MODEL_MESSAGE_PARTS
  }
}

function deepseekV4VisionProfile(
  canonicalModel: string,
  modelIds: readonly string[] = [canonicalModel]
): ModelContextProfile {
  return {
    ...deepseekV4Profile(canonicalModel, modelIds),
    inputModalities: ['text', 'image'],
    messageParts: ['text', 'image_url']
  }
}

function mergeModelContextProfile(
  canonicalModel: string,
  current: ModelContextProfile | undefined,
  input: ModelContextProfileConfig
): ModelContextProfile {
  const compaction = input.contextCompaction ?? {}
  const configuredContextWindowTokens = input.contextWindowTokens ?? current?.contextWindowTokens
  const softThreshold = compaction.softThreshold ?? input.softThreshold ?? thresholdFromWindow({
    contextWindowTokens: configuredContextWindowTokens,
    ratio: compaction.softRatio ?? input.softRatio,
    fallbackRatio: current
      ? current.softThreshold / current.contextWindowTokens
      : DEEPSEEK_V4_SOFT_THRESHOLD_RATIO,
    fallbackThreshold: current?.softThreshold
  })
  const hardThreshold = compaction.hardThreshold ?? input.hardThreshold ?? thresholdFromWindow({
    contextWindowTokens: configuredContextWindowTokens,
    ratio: compaction.hardRatio ?? input.hardRatio,
    fallbackRatio: current
      ? current.hardThreshold / current.contextWindowTokens
      : DEEPSEEK_V4_HARD_THRESHOLD_RATIO,
    fallbackThreshold: current?.hardThreshold
  })
  const contextWindowTokens =
    configuredContextWindowTokens ?? Math.max(softThreshold ?? 0, hardThreshold ?? 0)
  if (!contextWindowTokens || !softThreshold || !hardThreshold) {
    throw new Error(`model context profile "${canonicalModel}" needs a context window or thresholds`)
  }
  if (hardThreshold < softThreshold) {
    throw new Error(`model context profile "${canonicalModel}" hard threshold must be >= soft threshold`)
  }
  const modelIds = uniqueModelIds([
    canonicalModel,
    ...(current?.modelIds ?? []),
    ...(input.aliases ?? [])
  ])
  return {
    canonicalModel,
    modelIds,
    contextWindowTokens,
    maxOutputTokens: input.maxOutputTokens ?? current?.maxOutputTokens,
    softThreshold,
    hardThreshold,
    inputModalities: uniqueModelCapabilityValues(input.inputModalities ?? current?.inputModalities ?? DEFAULT_MODEL_INPUT_MODALITIES),
    outputModalities: uniqueModelCapabilityValues(input.outputModalities ?? current?.outputModalities ?? DEFAULT_MODEL_OUTPUT_MODALITIES),
    supportsToolCalling: input.supportsToolCalling ?? current?.supportsToolCalling ?? true,
    messageParts: uniqueModelCapabilityValues(input.messageParts ?? current?.messageParts ?? DEFAULT_MODEL_MESSAGE_PARTS),
    isExplicitOverride: true
  }
}

function thresholdFromWindow(input: {
  contextWindowTokens: number | undefined
  ratio: number | undefined
  fallbackRatio: number
  fallbackThreshold: number | undefined
}): number | undefined {
  if (!input.contextWindowTokens) return input.fallbackThreshold
  return Math.floor(input.contextWindowTokens * (input.ratio ?? input.fallbackRatio))
}

function modelProfileGroupsFromConfig(
  config: ContextCompactionConfig | ModelConfig | ModelProfileConfigSource | undefined
): Array<Record<string, ModelContextProfileConfig>> {
  if (!config) return []
  if ('models' in config || 'contextCompaction' in config) {
    return [
      ...(config.contextCompaction?.modelProfiles ? [config.contextCompaction.modelProfiles] : []),
      ...(config.models?.profiles ? [config.models.profiles] : [])
    ]
  }
  if ('profiles' in config) {
    return config.profiles ? [config.profiles] : []
  }
  if ('modelProfiles' in config) {
    return config.modelProfiles ? [config.modelProfiles] : []
  }
  return []
}

function uniqueModelIds(values: readonly string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const value of values) {
    const normalized = normalizeModelId(value)
    if (!normalized || seen.has(normalized)) continue
    seen.add(normalized)
    out.push(normalized)
  }
  return out
}

function uniqueModelCapabilityValues<T extends string>(values: readonly T[]): T[] {
  const out: T[] = []
  const seen = new Set<T>()
  for (const value of values) {
    if (seen.has(value)) continue
    seen.add(value)
    out.push(value)
  }
  return out
}

function normalizeModelId(model: string | undefined): string {
  const normalized = model?.trim().toLowerCase() ?? ''
  return normalized === 'auto' ? '' : normalized
}
