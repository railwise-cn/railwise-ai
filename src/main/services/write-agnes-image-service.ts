import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import {
  DEFAULT_AGNES_BASE_URL,
  DEFAULT_AGNES_IMAGE_MODEL,
  DEFAULT_AGNES_PROVIDER_ID,
  FALLBACK_AGNES_IMAGE_MODEL,
  type AppSettingsV1,
  type ImageGenerationProtocol,
  type ModelProviderProfileV1,
  getModelProviderSettings,
  normalizeModelProviderId,
  resolveKunImageGenerationSettings
} from '../../shared/app-settings'
import {
  createImageGenClient,
  dashscopeImageGenerationUrl,
  geminiImageGenerationUrl
} from '../../../kun/src/adapters/tool/image-gen-tool-provider.js'
import {
  AGNES_IMAGE_DIRECTORY,
  isAgnesImageSize,
  type AgnesImageGenerationPayload,
  type AgnesImageGenerationResult
} from '../../shared/agnes-image'
import { upstreamOpenAiImagesGenerationsUrl } from '../../shared/openai-compat-url'
import {
  normalizePathSeparators,
  resolveOpenTargetPath,
  resolveTargetPathWithinWorkspace
} from './workspace-paths'

const AGNES_IMAGE_TIMEOUT_MS = 120_000
const MAX_AGNES_IMAGE_PROMPT_CHARS = 8_000
const MAX_DOWNLOADED_IMAGE_BYTES = 25 * 1024 * 1024

type AgnesImageRequest = {
  url: string
  apiKey: string
  model: string
  prompt: string
  size: string
}

type ResolvedAgnesImageClientRequest = AgnesImageRequest & {
  baseUrl: string
  protocol: ImageGenerationProtocol
  timeoutMs: number
}

type DownloadedImage = {
  bytes: Buffer
  mimeType: string
}

const IMAGE_EXTENSION_BY_MIME = new Map([
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
  ['image/jpg', '.jpg'],
  ['image/webp', '.webp'],
  ['image/gif', '.gif']
])

function findExactModelProvider(
  settings: AppSettingsV1,
  providerId: string
): ModelProviderProfileV1 | undefined {
  const targetId = normalizeModelProviderId(providerId)
  if (!targetId) return undefined
  return getModelProviderSettings(settings).providers.find((provider) => provider.id === targetId)
}

function resolveImageEndpointUrl(baseUrl: string, protocol: ImageGenerationProtocol, model = ''): string {
  if (protocol === 'minimax-image') {
    const normalized = baseUrl.trim().replace(/\/+$/, '')
    const lower = normalized.toLowerCase()
    if (!normalized) return '/v1/image_generation'
    if (lower.endsWith('/v1/image_generation') || lower.endsWith('/image_generation')) return normalized
    if (lower.endsWith('/v1')) return `${normalized}/image_generation`
    return `${normalized}/v1/image_generation`
  }
  if (protocol === 'dashscope-image') {
    return dashscopeImageGenerationUrl(baseUrl)
  }
  if (protocol === 'gemini-image') {
    return geminiImageGenerationUrl(baseUrl, model || 'gemini-3-pro-image-preview')
  }
  return upstreamOpenAiImagesGenerationsUrl(baseUrl)
}

function missingImageConfigMessage(locale: AppSettingsV1['locale']): string {
  return locale === 'zh'
    ? '未配置图片生成服务，请前往「设置 → 图片生成」或「供应商」完成配置。'
    : 'Image generation is not configured. Go to Settings > Image Generation or Providers to complete setup.'
}

function defaultModelForImageProvider(provider: ModelProviderProfileV1): string {
  const imageModels = provider.image?.models ?? []
  if (provider.id === DEFAULT_AGNES_PROVIDER_ID && imageModels.includes(DEFAULT_AGNES_IMAGE_MODEL)) {
    return DEFAULT_AGNES_IMAGE_MODEL
  }
  return imageModels[0]?.trim() || (provider.id === DEFAULT_AGNES_PROVIDER_ID ? DEFAULT_AGNES_IMAGE_MODEL : '')
}

function resolveAgnesImageClientRequest(
  settings: AppSettingsV1,
  payload: AgnesImageGenerationPayload
): ResolvedAgnesImageClientRequest {
  const prompt = payload.prompt.trim()
  if (!prompt) throw new Error('Image prompt is required.')
  if (prompt.length > MAX_AGNES_IMAGE_PROMPT_CHARS) {
    throw new Error(`Image prompt is too long. Keep it under ${MAX_AGNES_IMAGE_PROMPT_CHARS} characters.`)
  }
  const size = isAgnesImageSize(payload.size) ? payload.size : '1536x1024'

  const explicitProviderId = normalizeModelProviderId(payload.providerId)
  // 1. Honor an explicitly requested provider ID via exact ID match only (never fall back to providers[0] / DeepSeek).
  if (explicitProviderId) {
    const explicitProvider = findExactModelProvider(settings, explicitProviderId)
    if (explicitProvider?.apiKey.trim()) {
      const baseUrl =
        explicitProvider.image?.baseUrl.trim() ||
        explicitProvider.baseUrl.trim() ||
        (explicitProvider.id === DEFAULT_AGNES_PROVIDER_ID ? DEFAULT_AGNES_BASE_URL : '')
      if (baseUrl) {
        const protocol: ImageGenerationProtocol = explicitProvider.image?.protocol ?? 'openai-images'
        const defaultModel = defaultModelForImageProvider(explicitProvider)
        const model = payload.model?.trim() || defaultModel || DEFAULT_AGNES_IMAGE_MODEL
        return {
          url: resolveImageEndpointUrl(baseUrl, protocol, model),
          baseUrl,
          protocol,
          apiKey: explicitProvider.apiKey.trim(),
          model,
          prompt,
          size,
          timeoutMs: AGNES_IMAGE_TIMEOUT_MS
        }
      }
    }
    throw new Error(missingImageConfigMessage(settings.locale))
  }

  // 2. Prioritize unified image generation settings when enabled and configured.
  const unified = resolveKunImageGenerationSettings(settings)
  if (unified.enabled && unified.apiKey.trim() && unified.baseUrl.trim()) {
    const requestedModel = payload.model?.trim()
    const isLegacyAgnesModel =
      requestedModel === DEFAULT_AGNES_IMAGE_MODEL || requestedModel === FALLBACK_AGNES_IMAGE_MODEL
    const model = requestedModel && !isLegacyAgnesModel
      ? requestedModel
      : unified.model.trim() || requestedModel || DEFAULT_AGNES_IMAGE_MODEL
    const baseUrl = unified.baseUrl.trim()
    return {
      url: resolveImageEndpointUrl(baseUrl, unified.protocol, model),
      baseUrl,
      protocol: unified.protocol,
      apiKey: unified.apiKey.trim(),
      model,
      prompt,
      size,
      timeoutMs: unified.timeoutMs || AGNES_IMAGE_TIMEOUT_MS
    }
  }

  // 3. Migration compatibility fallback: use a saved legacy agnes-ai profile only if it exists by exact ID and has an API key.
  const legacyAgnesProvider = findExactModelProvider(settings, DEFAULT_AGNES_PROVIDER_ID)
  if (legacyAgnesProvider?.apiKey.trim()) {
    const baseUrl =
      legacyAgnesProvider.image?.baseUrl.trim() ||
      legacyAgnesProvider.baseUrl.trim() ||
      DEFAULT_AGNES_BASE_URL
    const model =
      payload.model?.trim() ||
      defaultModelForImageProvider(legacyAgnesProvider) ||
      DEFAULT_AGNES_IMAGE_MODEL
    const protocol: ImageGenerationProtocol = legacyAgnesProvider.image?.protocol ?? 'openai-images'
    return {
      url: resolveImageEndpointUrl(baseUrl, protocol, model),
      baseUrl,
      protocol,
      apiKey: legacyAgnesProvider.apiKey.trim(),
      model,
      prompt,
      size,
      timeoutMs: AGNES_IMAGE_TIMEOUT_MS
    }
  }

  throw new Error(missingImageConfigMessage(settings.locale))
}

export function buildAgnesImageRequest(
  settings: AppSettingsV1,
  payload: AgnesImageGenerationPayload
): AgnesImageRequest {
  const { url, apiKey, model, prompt, size } = resolveAgnesImageClientRequest(settings, payload)
  return { url, apiKey, model, prompt, size }
}

export async function generateAgnesImage(
  settings: AppSettingsV1,
  payload: AgnesImageGenerationPayload
): Promise<AgnesImageGenerationResult> {
  try {
    const request = resolveAgnesImageClientRequest(settings, payload)
    const client = createImageGenClient({
      protocol: request.protocol,
      baseUrl: request.baseUrl,
      apiKey: request.apiKey
    })
    const generated = await client.generate({
      prompt: request.prompt,
      model: request.model,
      size: request.size,
      timeoutMs: request.timeoutMs,
      signal: AbortSignal.timeout(request.timeoutMs)
    })
    const mimeType = normalizeImageMimeType(generated.mimeType)
    if (generated.data.length > MAX_DOWNLOADED_IMAGE_BYTES) {
      return { ok: false, message: 'Generated image exceeds the 25 MB size limit.' }
    }
    const saved = await saveGeneratedWorkspaceImage(payload, {
      bytes: generated.data,
      mimeType
    })
    return {
      ok: true,
      path: saved.path,
      markdownPath: saved.markdownPath,
      mimeType,
      size: generated.data.length,
      model: request.model,
      prompt: request.prompt,
      createdAt: saved.createdAt
    }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

function normalizeImageMimeType(raw: string | null): string {
  const mimeType = raw?.split(';')[0]?.trim().toLowerCase() ?? ''
  return IMAGE_EXTENSION_BY_MIME.has(mimeType) ? mimeType : 'image/png'
}

async function saveGeneratedWorkspaceImage(
  payload: AgnesImageGenerationPayload,
  image: DownloadedImage
): Promise<{ path: string; markdownPath: string; createdAt: string }> {
  const currentFilePath = await resolveOpenTargetPath(payload.currentFilePath, payload.workspaceRoot, {
    allowBasenameFallback: false
  })
  const imageDirectory = payload.imageDirectory?.trim() || AGNES_IMAGE_DIRECTORY
  const imageDir = await resolveTargetPathWithinWorkspace(imageDirectory, payload.workspaceRoot)
  await mkdir(imageDir, { recursive: true })

  const targetPath = await resolveTargetPathWithinWorkspace(
    join(imageDir, buildGeneratedImageName(image.mimeType)),
    payload.workspaceRoot
  )
  await mkdir(dirname(targetPath), { recursive: true })
  await writeFile(targetPath, image.bytes)

  return {
    path: targetPath,
    markdownPath: normalizePathSeparators(relative(dirname(currentFilePath), targetPath)),
    createdAt: new Date().toISOString()
  }
}

function buildGeneratedImageName(mimeType: string, now = new Date()): string {
  const iso = now.toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-')
  const extension = IMAGE_EXTENSION_BY_MIME.get(mimeType) ?? '.png'
  const safeExtension = /^\.[a-z0-9]+$/i.test(extension) ? extension : '.png'
  return `write-image-${iso}-${randomUUID().slice(0, 8)}${safeExtension}`
}
