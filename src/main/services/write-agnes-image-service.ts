import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import {
  DEFAULT_AGNES_BASE_URL,
  DEFAULT_AGNES_IMAGE_MODEL,
  DEFAULT_AGNES_PROVIDER_ID,
  type AppSettingsV1,
  type ImageGenerationProtocol,
  getModelProviderProfile,
  resolveKunImageGenerationSettings
} from '../../shared/app-settings'
import { createImageGenClient } from '../../../kun/src/adapters/tool/image-gen-tool-provider.js'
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

  const explicitProviderId = payload.providerId?.trim()
  const agnesProvider = getModelProviderProfile(
    settings,
    explicitProviderId || DEFAULT_AGNES_PROVIDER_ID
  )
  if (agnesProvider.apiKey.trim()) {
    const baseUrl = agnesProvider.baseUrl.trim() || DEFAULT_AGNES_BASE_URL
    const model = payload.model?.trim() || DEFAULT_AGNES_IMAGE_MODEL
    const protocol: ImageGenerationProtocol = agnesProvider.image?.protocol ?? 'openai-images'
    return {
      url: upstreamOpenAiImagesGenerationsUrl(baseUrl),
      baseUrl,
      protocol,
      apiKey: agnesProvider.apiKey.trim(),
      model,
      prompt,
      size,
      timeoutMs: AGNES_IMAGE_TIMEOUT_MS
    }
  }

  // Fallback to unified image generation settings when Agnes API key is not configured
  if (!explicitProviderId) {
    const unified = resolveKunImageGenerationSettings(settings)
    if (unified.enabled && unified.apiKey.trim() && unified.baseUrl.trim()) {
      const requestedModel = payload.model?.trim()
      const model = requestedModel && requestedModel !== DEFAULT_AGNES_IMAGE_MODEL
        ? requestedModel
        : unified.model.trim() || DEFAULT_AGNES_IMAGE_MODEL
      const baseUrl = unified.baseUrl.trim()
      return {
        url: upstreamOpenAiImagesGenerationsUrl(baseUrl),
        baseUrl,
        protocol: unified.protocol,
        apiKey: unified.apiKey.trim(),
        model,
        prompt,
        size,
        timeoutMs: unified.timeoutMs || AGNES_IMAGE_TIMEOUT_MS
      }
    }
  }

  throw new Error('Agnes AI API Key is missing. Add it in Settings > Agents > Model Provider (or configure unified Image Generation).')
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
      enabled: true,
      protocol: request.protocol,
      baseUrl: request.baseUrl,
      apiKey: request.apiKey,
      model: request.model,
      defaultSize: request.size,
      timeoutMs: request.timeoutMs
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
      createdAt: saved.createdAt,
      ...(generated.revisedPrompt ? { revisedPrompt: generated.revisedPrompt } : {})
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
  return `agnes-image-${iso}-${randomUUID().slice(0, 8)}${safeExtension}`
}
