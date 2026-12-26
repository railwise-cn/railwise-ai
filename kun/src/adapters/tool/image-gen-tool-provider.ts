import { randomBytes } from 'node:crypto'
import { lstat, mkdir, readFile, realpath } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import type { KunCapabilitiesConfig } from '../../contracts/capabilities.js'
import type { AttachmentStore } from '../../attachments/attachment-store.js'
import { detectImage } from '../../attachments/attachment-store.js'
import type { ToolResultImageRef } from '../../contracts/items.js'
import { persistToolResultImage } from '../../services/tool-result-image-store.js'
import type { CapabilityToolProvider } from './capability-registry.js'
import { LocalToolHost } from './local-tool-host.js'
import { resolveWorkspacePath } from './builtin-tool-utils.js'
import { atomicWriteFile } from '../file/atomic-write.js'

const GENERATED_IMAGE_DIR = '.workwise/images'
const MAX_REFERENCE_IMAGE_BYTES = 10 * 1024 * 1024
const MAX_DOWNLOADED_IMAGE_BYTES = 25 * 1024 * 1024
const MINIMAX_MAX_PROMPT_CHARS = 1500
const REFERENCE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])
const ASPECT_RATIOS = new Set(['1:1', '4:3', '3:4', '16:9', '9:16', '3:2', '2:3', '21:9'])
const SIZE_TIERS: Record<string, number> = { '1K': 1024, '2K': 2048 }
const SIZE_STEP = 64
const MIN_EDGE = 256

const SEEDREAM_2K_SIZES: Record<string, string> = {
  '1:1': '2048x2048',
  '2:3': '1664x2496',
  '3:2': '2496x1664',
  '3:4': '1728x2304',
  '4:3': '2304x1728',
  '9:16': '1600x2848',
  '16:9': '2848x1600',
  '21:9': '3136x1344'
}

const DASHSCOPE_1K_SIZES: Record<string, string> = {
  '1:1': '1536x1536',
  '2:3': '1024x1536',
  '3:2': '1536x1024',
  '3:4': '1152x1536',
  '4:3': '1536x1152',
  '9:16': '896x1600',
  '16:9': '1600x896',
  '21:9': '1792x768'
}

const DASHSCOPE_2K_SIZES: Record<string, string> = {
  '1:1': '2048x2048',
  '2:3': '1664x2496',
  '3:2': '2496x1664',
  '3:4': '1728x2368',
  '4:3': '2368x1728',
  '9:16': '1536x2688',
  '16:9': '2688x1536',
  '21:9': '2688x1152'
}

export type GeneratedImage = { data: Buffer; mimeType: string }

export type ImageGenRequest = {
  prompt: string
  model: string
  size?: string
  aspectRatio?: string
  imageSize?: string
  timeoutMs: number
  signal: AbortSignal
}

export type ImageGenEditRequest = ImageGenRequest & {
  images: { name: string; mimeType: string; data: Buffer }[]
}

export class ImageGenHttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: string
  ) {
    super(`HTTP ${status}: ${body.slice(0, 500)}`)
  }
}

/**
 * Node's fetch reports every network failure as a bare `TypeError: fetch
 * failed`, hiding the actionable detail (DNS, refused connection, TLS, …)
 * in the `cause` chain. Flatten that chain into one readable message.
 */
export function describeNetworkError(error: unknown): string {
  const parts: string[] = []
  let current: unknown = error
  for (let depth = 0; depth < 5 && current != null; depth += 1) {
    if (current instanceof AggregateError && current.errors.length > 0) {
      current = current.errors[0]
      continue
    }
    if (!(current instanceof Error)) {
      parts.push(String(current))
      break
    }
    const code = (current as { code?: unknown }).code
    const codeText = typeof code === 'string' ? code : ''
    const message = current.message.trim()
    if (message) {
      parts.push(codeText && !message.includes(codeText) ? `${message} (${codeText})` : message)
    } else if (codeText) {
      parts.push(codeText)
    }
    current = current.cause
  }
  const unique = parts.filter((part, index) => parts.indexOf(part) === index)
  return unique.join(': ') || 'unknown network error'
}

function imageFetchFailure(
  url: string,
  error: unknown,
  request: { timeoutMs: number }
): Error {
  const target = url.split('?')[0]
  if (error instanceof DOMException && error.name === 'TimeoutError') {
    return new Error(`image request to ${target} timed out after ${request.timeoutMs}ms`, { cause: error })
  }
  if (error instanceof DOMException && error.name === 'AbortError') {
    return new Error(`image request to ${target} was canceled`, { cause: error })
  }
  return new Error(`image request to ${target} failed: ${describeNetworkError(error)}`, { cause: error })
}

export interface ImageGenClient {
  id: string
  generate(request: ImageGenRequest): Promise<GeneratedImage>
  edit(request: ImageGenEditRequest): Promise<GeneratedImage>
}

export type ImageGenDiagnostic = {
  id: 'imageGen'
  enabled: boolean
  available: boolean
  model?: string
  reason?: string
}

export type ImageGenToolProviderOptions = {
  client?: ImageGenClient
  attachmentStore?: AttachmentStore
  toolImageDataDir?: string
  nowIso?: () => string
}

export type ImageGenToolProviderBuildResult = {
  providers: CapabilityToolProvider[]
  diagnostics: ImageGenDiagnostic[]
  available: boolean
}

/**
 * Map UI-friendly aspect ratio + size tier to an OpenAI-compatible "WxH"
 * size string. Long edge anchors to the tier (1K→1024, 2K→2048), short edge
 * follows the ratio snapped to multiples of 64 with a 256px floor. Both args
 * absent → fall back to the configured default (may be undefined or 'auto').
 */
export function mapImageSize(
  aspectRatio: string | undefined,
  imageSize: string | undefined,
  defaultSize: string | undefined,
  model?: string
): string | undefined {
  if (!aspectRatio && !imageSize) return defaultSize
  const parsed = parseRatio(aspectRatio)
  const normalizedModel = model?.trim().toLowerCase() ?? ''
  if (/^gpt-image/i.test(normalizedModel)) {
    if (!parsed || parsed.w === parsed.h) return '1024x1024'
    return parsed.w > parsed.h ? '1536x1024' : '1024x1536'
  }
  if (/^dall-e-3/i.test(normalizedModel)) {
    if (!parsed || parsed.w === parsed.h) return '1024x1024'
    return parsed.w > parsed.h ? '1792x1024' : '1024x1792'
  }
  if (/^dall-e-2/i.test(normalizedModel)) {
    return '1024x1024'
  }
  if (/seedream/i.test(normalizedModel)) {
    return SEEDREAM_2K_SIZES[aspectRatio ?? '1:1'] ?? SEEDREAM_2K_SIZES['1:1']
  }
  if (/^(qwen-image|wan2\.)/i.test(normalizedModel)) {
    const table = imageSize === '2K' ? DASHSCOPE_2K_SIZES : DASHSCOPE_1K_SIZES
    return table[aspectRatio ?? '1:1'] ?? table['1:1']
  }
  const tier = SIZE_TIERS[imageSize ?? ''] ?? SIZE_TIERS['1K']
  if (!parsed) return `${tier}x${tier}`
  const { w, h } = parsed
  if (w === h) return `${tier}x${tier}`
  const short = Math.max(MIN_EDGE, Math.round((tier * Math.min(w, h)) / Math.max(w, h) / SIZE_STEP) * SIZE_STEP)
  return w > h ? `${tier}x${short}` : `${short}x${tier}`
}

function parseRatio(aspectRatio: string | undefined): { w: number; h: number } | null {
  if (!aspectRatio || !ASPECT_RATIOS.has(aspectRatio)) return null
  const [w, h] = aspectRatio.split(':').map(Number)
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null
  return { w, h }
}

export function buildImageGenToolProviders(
  config: KunCapabilitiesConfig['imageGen'] | undefined,
  options: ImageGenToolProviderOptions = {}
): ImageGenToolProviderBuildResult {
  if (!config?.enabled) {
    return { providers: [], diagnostics: [], available: false }
  }

  const missing = [
    !config.baseUrl ? 'baseUrl' : undefined,
    !config.apiKey ? 'apiKey' : undefined,
    !config.model ? 'model' : undefined
  ].filter((field): field is string => Boolean(field))

  if (missing.length > 0) {
    const reason = `image generation provider is not configured (missing ${missing.join(', ')})`
    return {
      providers: [{ id: 'imageGen', kind: 'image', enabled: true, available: false, reason, tools: [] }],
      diagnostics: [{ id: 'imageGen', enabled: true, available: false, model: config.model, reason }],
      available: false
    }
  }

  const client = options.client ?? createImageGenClient(config)
  const model = config.model!
  const protocol = config.protocol ?? 'openai-images'
  const isMiniMax = protocol === 'minimax-image' || client.id === 'minimax-image'
  const isHighTextCapability =
    !isMiniMax &&
    (protocol === 'dashscope-image' ||
      protocol === 'gemini-image' ||
      /seedream|qwen-image|wan2\.|gemini|nano-banana|gpt-image/i.test(model))

  const providerGuidance = isMiniMax
    ? [
        `Active provider: MiniMax (${model}).`,
        `Hard limit: prompt MUST be under ${MINIMAX_MAX_PROMPT_CHARS} characters (keep under 1200 chars).`,
        'IMPORTANT capability boundary: MiniMax image-01 is a text-to-image model whose subject_reference ONLY supports human portrait faces (character) — it CANNOT reliably perform architecture/landscape/product photo-to-poster redesign or render Chinese poster typography, and will invent garbled pseudo-English text if asked for infographics, charts, diagrams, posters with text, or labeled badges.',
        'For MiniMax image-01: ONLY generate clean text-free visual scenes/covers/editorial illustrations with ZERO words, ZERO labels, ZERO numbers, and NEVER include words like "infographic", "diagram", "chart", "label", or "caption" in the prompt.',
        'If the user uploads architecture/landscape/product photos asking for Xiaohongshu-style photo-to-poster redesign or Chinese typography while MiniMax image-01 is active, do NOT waste turns hallucinating unrelated cartoons or running multi-step Python compositing loops that delete output images — explain honestly that MiniMax image-01 does not support non-portrait image-to-image or Chinese poster typography and recommend switching with 1 click in Settings → Image Generation to Doubao Seedream (火山方舟), Qwen-Image / Wan (阿里云百炼), or Gemini Nano Banana.',
        'If the user needs a Chinese infographic, formula breakdown, cost table diagram, or technical flowchart with exact Chinese text, author a clean vector .svg file directly instead of calling generate_image with MiniMax.'
      ].join(' ')
    : isHighTextCapability
      ? [
          `Active provider: ${model} (${protocol}), capable of high-fidelity image-to-image (pass user-uploaded photo IDs via reference_attachment_ids) and crisp typography.`,
          'When rendering text in an image, keep labels concise (<= 25 Chinese characters total), wrap exact text in quotation marks, and avoid dense paragraphs.',
          'Never delete or rename generated image files returned by generate_image so the user can always open and download every deliverable card directly.'
        ].join(' ')
      : 'Keep any embedded text minimal and short to avoid garbled typography. Never delete or rename generated image files returned by generate_image.'

  const tool = LocalToolHost.defineTool({
    name: 'generate_image',
    description: [
      'Generate or transform an image using the configured image provider.',
      providerGuidance,
      'For image-to-image / photo-to-poster tasks using user-uploaded chat photos, pass their attachment IDs via reference_attachment_ids (or pass workspace files via reference_image_paths).',
      `The generated image is saved under ${GENERATED_IMAGE_DIR}/ (or output_path) in the workspace and returned with inline visual preview so vision-capable models can inspect it directly. Never delete saved output files afterwards.`,
      'Generates exactly one image per call; call again for variations or additional photos.'
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Detailed description of the image to generate' },
        aspect_ratio: { type: 'string', enum: [...ASPECT_RATIOS] },
        image_size: { type: 'string', enum: Object.keys(SIZE_TIERS), description: 'Resolution tier, defaults to 1K' },
        reference_attachment_ids: {
          type: 'array',
          items: { type: 'string' },
          maxItems: config.maxReferenceImages,
          description: 'Attachment IDs (att_...) of user-uploaded images in this thread for image-to-image guidance'
        },
        reference_image_paths: {
          type: 'array',
          items: { type: 'string' },
          maxItems: config.maxReferenceImages,
          description: 'Workspace-relative paths (or att_... attachment IDs) of reference images for image-to-image guidance'
        },
        output_path: {
          type: 'string',
          description: 'Optional workspace-relative output path or stem. PNG/JPEG/WebP extension is normalized to the actual result.'
        }
      },
      required: ['prompt'],
      additionalProperties: false
    },
    policy: 'untrusted',
    execute: async (args, context) => {
      const startedAt = Date.now()
      const prompt = pickString(args.prompt)
      if (!prompt) return toolError('invalid_prompt', 'prompt is required')

      const aspectRatio = pickString(args.aspect_ratio)
      const imageSize = pickString(args.image_size)
      const requestedOutputPath = pickString(args.output_path)
      const size = mapImageSize(aspectRatio, imageSize, config.defaultSize, model)

      if (isMiniMax && prompt.length >= MINIMAX_MAX_PROMPT_CHARS) {
        return toolError(
          'prompt_too_long',
          `MiniMax ${model} requires prompt length < ${MINIMAX_MAX_PROMPT_CHARS} characters (got ${prompt.length}). Shorten the prompt to <= 1200 characters and describe a clean, text-free visual scene.`
        )
      }

      const references = await collectReferenceImages(
        args.reference_image_paths,
        context.workspace,
        config.maxReferenceImages,
        {
          attachmentIds: args.reference_attachment_ids,
          attachmentStore: options.attachmentStore,
          threadId: context.threadId
        }
      )
      if ('error' in references) return references.error

      const endpoint = references.images.length > 0 ? 'edits' : 'generations'
      let image: GeneratedImage
      try {
        const request: ImageGenRequest = {
          prompt,
          model,
          ...(size && size !== 'auto' ? { size } : {}),
          ...(aspectRatio ? { aspectRatio } : {}),
          ...(imageSize ? { imageSize } : {}),
          timeoutMs: config.timeoutMs,
          signal: context.abortSignal
        }
        image = endpoint === 'edits'
          ? await client.edit({ ...request, images: references.images })
          : await client.generate(request)
      } catch (error) {
        if (error instanceof ImageGenHttpError) {
          if (endpoint === 'edits' && (error.status === 404 || error.status === 405 || error.status === 501)) {
            return toolError(
              'edits_unsupported',
              'the configured image provider does not support reference images (/images/edits); retry generate_image without reference_image_paths'
            )
          }
          return toolError('provider_error', error.message, telemetry(startedAt, client.id))
        }
        return toolError('generation_failed', errorMessage(error), telemetry(startedAt, client.id))
      }

      const detected = detectImage(image.data)
      const mimeType = detected?.mimeType ?? image.mimeType ?? 'image/png'
      const ext = mimeType === 'image/jpeg' ? 'jpg' : mimeType === 'image/webp' ? 'webp' : 'png'
      const stamp = (options.nowIso?.() ?? new Date().toISOString()).replace(/\D/g, '').slice(0, 14)
      const defaultFileName = `img-${stamp}-${randomBytes(2).toString('hex')}.${ext}`
      const relativePath = requestedOutputPath
        ? normalizedImageOutputPath(requestedOutputPath, ext)
        : `${GENERATED_IMAGE_DIR}/${defaultFileName}`
      if (!relativePath) {
        return toolError(
          'invalid_output_path',
          'output_path must be a workspace-relative PNG, JPEG, or WebP path'
        )
      }
      const fileName = basename(relativePath)
      // Forward slashes regardless of platform: the path is echoed back to the
      // model and rendered in chat, where POSIX-style relative paths are expected.
      const { absolutePath } = await resolveWorkspacePath(relativePath, context)
      await mkdir(dirname(absolutePath), { recursive: true })
      await atomicWriteFile(absolutePath, image.data, {
        beforeReplace: async () => {
          await resolveWorkspacePath(absolutePath, context)
        }
      })

      const warnings: string[] = []
      const attachments: { id: string; name: string; mimeType: string; width?: number; height?: number }[] = []
      if (options.attachmentStore) {
        try {
          const attachment = await options.attachmentStore.create({
            name: fileName,
            data: image.data,
            mimeType,
            threadId: context.threadId,
            workspace: context.workspace
          })
          attachments.push({
            id: attachment.id,
            name: attachment.name,
            mimeType: attachment.mimeType,
            ...(attachment.width ? { width: attachment.width } : {}),
            ...(attachment.height ? { height: attachment.height } : {})
          })
        } catch (error) {
          warnings.push(`inline preview unavailable: ${errorMessage(error)}`)
        }
      } else {
        warnings.push('inline preview unavailable: attachment store is disabled')
      }

      const toolImages: ToolResultImageRef[] = []
      if (options.toolImageDataDir) {
        try {
          const persisted = await persistToolResultImage({
            dataDir: options.toolImageDataDir,
            threadId: context.threadId,
            image: {
              dataBase64: image.data.toString('base64'),
              mimeType,
              label: relativePath
            }
          })
          if (persisted) toolImages.push(persisted)
        } catch {
          // Non-fatal: the saved workspace image and UI attachment remain valid.
        }
      }

      return {
        output: {
          files: [{
            relativePath,
            absolutePath,
            mimeType,
            byteSize: image.data.byteLength,
            ...(detected?.width ? { width: detected.width } : {}),
            ...(detected?.height ? { height: detected.height } : {})
          }],
          attachments,
          model,
          ...(size ? { size } : {}),
          endpoint,
          visualPreviewAttached: toolImages.length > 0,
          warnings,
          telemetry: telemetry(startedAt, client.id)
        },
        ...(toolImages.length > 0 ? { images: toolImages } : {})
      }
    }
  })

  return {
    providers: [{ id: 'imageGen', kind: 'image', enabled: true, available: true, tools: [tool] }],
    diagnostics: [{ id: 'imageGen', enabled: true, available: true, model }],
    available: true
  }
}

export function normalizedImageOutputPath(
  rawPath: string,
  actualExtension: 'png' | 'jpg' | 'webp'
): string | null {
  const normalized = rawPath.trim().replaceAll('\\', '/')
  if (!normalized || normalized.startsWith('/') || /^[a-zA-Z]:\//.test(normalized)) return null
  const currentExtension = extname(normalized).toLowerCase()
  if (currentExtension && !['.png', '.jpg', '.jpeg', '.webp'].includes(currentExtension)) return null
  const stem = currentExtension ? normalized.slice(0, -currentExtension.length) : normalized
  if (!stem || stem.split('/').some((segment) => !segment || segment === '.' || segment === '..')) {
    return null
  }
  return `${stem}.${actualExtension}`
}

type ReferenceImages = { images: { name: string; mimeType: string; data: Buffer }[] }
type ReferenceError = { error: { output: unknown; isError: true } }

export async function collectReferenceImages(
  value: unknown,
  workspace: string,
  maxCount: number,
  extra?: {
    attachmentIds?: unknown
    attachmentStore?: AttachmentStore
    threadId?: string
  }
): Promise<ReferenceImages | ReferenceError> {
  if (value !== undefined && value !== null && !Array.isArray(value)) {
    return { error: toolError('invalid_reference_path', 'reference_image_paths must be an array of strings') }
  }
  if (extra?.attachmentIds !== undefined && extra.attachmentIds !== null && !Array.isArray(extra.attachmentIds)) {
    return { error: toolError('invalid_reference_path', 'reference_attachment_ids must be an array of strings') }
  }

  const rawPaths = Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0).map((s) => s.trim())
    : []
  const explicitAttachmentIds = Array.isArray(extra?.attachmentIds)
    ? extra.attachmentIds.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0).map((s) => s.trim())
    : []

  const attachmentIdRe = /^att_[a-f0-9]{24}$/i
  const attachmentIds: string[] = [...explicitAttachmentIds]
  const workspacePaths: string[] = []
  for (const rawPath of rawPaths) {
    if (attachmentIdRe.test(rawPath)) {
      attachmentIds.push(rawPath)
    } else {
      workspacePaths.push(rawPath)
    }
  }

  const uniqueAttachmentIds = [...new Set(attachmentIds)]
  if (workspacePaths.length + uniqueAttachmentIds.length === 0) return { images: [] }
  if (workspacePaths.length + uniqueAttachmentIds.length > maxCount) {
    return { error: toolError('invalid_reference_path', `at most ${maxCount} reference images are allowed`) }
  }

  const images: ReferenceImages['images'] = []
  for (const attachmentId of uniqueAttachmentIds) {
    if (!extra?.attachmentStore) {
      return { error: toolError('invalid_reference_path', `attachment store is unavailable for ${attachmentId}`) }
    }
    let resolvedAttachment: Awaited<ReturnType<AttachmentStore['resolveContent']>>
    try {
      resolvedAttachment = await extra.attachmentStore.resolveContent(attachmentId, {
        ...(extra.threadId ? { threadId: extra.threadId } : {}),
        ...(workspace ? { workspace } : {})
      })
    } catch {
      return { error: toolError('invalid_reference_path', `reference attachment not found or unauthorized: ${attachmentId}`) }
    }
    if (resolvedAttachment.data.byteLength > MAX_REFERENCE_IMAGE_BYTES) {
      return { error: toolError('invalid_reference_path', `reference image exceeds ${MAX_REFERENCE_IMAGE_BYTES} byte limit: ${attachmentId}`) }
    }
    const detected = detectImage(resolvedAttachment.data)
    if (!detected || !REFERENCE_MIME_TYPES.has(detected.mimeType)) {
      return { error: toolError('invalid_reference_path', `reference attachment must be png, jpeg, or webp: ${attachmentId}`) }
    }
    images.push({
      name: resolvedAttachment.name || `${attachmentId}.png`,
      mimeType: detected.mimeType,
      data: resolvedAttachment.data
    })
  }

  if (workspacePaths.length === 0) return { images }

  let canonicalWorkspace: string
  try {
    canonicalWorkspace = await realpath(resolve(workspace))
  } catch {
    return { error: toolError('invalid_reference_path', 'workspace root is unavailable') }
  }
  for (const rawPath of workspacePaths) {
    const workspacePath = resolve(workspace)
    const resolved = resolve(workspacePath, rawPath)
    const rel = relative(workspacePath, resolved)
    if (rel.startsWith('..') || isAbsolute(rel)) {
      return { error: toolError('invalid_reference_path', `reference image must be inside the workspace: ${rawPath}`) }
    }
    let data: Buffer
    try {
      let cursor = workspacePath
      for (const segment of rel.split(/[\\/]+/).filter(Boolean)) {
        cursor = join(cursor, segment)
        if ((await lstat(cursor)).isSymbolicLink()) {
          return {
            error: toolError(
              'invalid_reference_path',
              `reference image path cannot contain a symbolic link or junction: ${rawPath}`
            )
          }
        }
      }
      const canonicalResolved = await realpath(resolved)
      const canonicalRel = relative(canonicalWorkspace, canonicalResolved)
      if (canonicalRel.startsWith('..') || isAbsolute(canonicalRel)) {
        return {
          error: toolError('invalid_reference_path', `reference image escapes the workspace: ${rawPath}`)
        }
      }
      data = await readFile(canonicalResolved)
    } catch {
      return { error: toolError('invalid_reference_path', `reference image not found: ${rawPath}`) }
    }
    if (data.byteLength > MAX_REFERENCE_IMAGE_BYTES) {
      return { error: toolError('invalid_reference_path', `reference image exceeds ${MAX_REFERENCE_IMAGE_BYTES} byte limit: ${rawPath}`) }
    }
    const detected = detectImage(data)
    if (!detected || !REFERENCE_MIME_TYPES.has(detected.mimeType)) {
      return { error: toolError('invalid_reference_path', `reference image must be png, jpeg, or webp: ${rawPath}`) }
    }
    images.push({ name: rawPath.split('/').pop() || 'reference.png', mimeType: detected.mimeType, data })
  }
  return { images }
}

type ImagesApiPayload = { data?: { b64_json?: string; url?: string }[] }
type MiniMaxImagePayload = {
  data?: {
    image_base64?: string[]
    image_urls?: string[]
  }
  base_resp?: {
    status_code?: number
    status_msg?: string
  }
}

type DashScopeImagePayload = {
  code?: string
  message?: string
  output?: {
    code?: string
    message?: string
    choices?: {
      message?: {
        content?: { image?: string; text?: string }[]
      }
    }[]
  }
}

type GeminiImagePayload = {
  candidates?: {
    finishReason?: string
    content?: {
      parts?: {
        text?: string
        inlineData?: { mimeType?: string; data?: string }
        inline_data?: { mime_type?: string; data?: string }
      }[]
    }
  }[]
  error?: { code?: number; message?: string; status?: string }
}

export function createImageGenClient(config: {
  protocol?: string
  baseUrl?: string
  apiKey?: string
}): ImageGenClient {
  if (config.protocol === 'minimax-image') {
    return new MiniMaxImageClient(config.baseUrl!, config.apiKey!)
  }
  if (config.protocol === 'dashscope-image') {
    return new DashScopeImageClient(config.baseUrl!, config.apiKey!)
  }
  if (config.protocol === 'gemini-image') {
    return new GeminiImageClient(config.baseUrl!, config.apiKey!)
  }
  return new OpenAiCompatImageClient(config.baseUrl!, config.apiKey!)
}

export function openaiImageEndpointUrl(baseUrl: string, endpoint: 'generations' | 'edits'): string {
  const normalized = baseUrl.trim().replace(/\/+$/, '')
  if (!normalized) return `/v1/images/${endpoint}`
  const stripped = normalized.replace(/\/images\/(?:generations|edits)$/i, '')
  return `${stripped}/images/${endpoint}`
}

function isDisallowedRemoteImageHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (!lower) return true
  if (lower === '169.254.169.254' || lower === 'metadata.google.internal') return true
  if (lower.startsWith('10.') || lower.startsWith('192.168.') || lower.startsWith('169.254.') || lower.startsWith('0.')) {
    return true
  }
  const m172 = lower.match(/^172\.(\d+)\./)
  if (m172) {
    const second = Number(m172[1])
    if (second >= 16 && second <= 31) return true
  }
  if (lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80:')) return true
  return false
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '')
  return lower === '127.0.0.1' || lower === 'localhost' || lower === '::1'
}

export async function downloadRemoteGeneratedImage(
  rawUrl: string,
  signal: AbortSignal,
  request: { timeoutMs: number },
  fallbackMimeType: string
): Promise<GeneratedImage> {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error(`image provider returned invalid download URL: ${rawUrl}`)
  }
  const loopback = isLoopbackHost(parsed.hostname)
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) {
    throw new Error(`refused insecure image download protocol: ${parsed.protocol}`)
  }
  if (!loopback && isDisallowedRemoteImageHost(parsed.hostname)) {
    throw new Error(`refused image download from private or metadata host: ${parsed.hostname}`)
  }
  let download: Response
  try {
    download = await fetch(parsed.toString(), { signal, redirect: 'follow' })
  } catch (error) {
    throw imageFetchFailure(rawUrl, error, request)
  }
  if (download.url) {
    try {
      const finalUrl = new URL(download.url)
      const finalLoopback = isLoopbackHost(finalUrl.hostname)
      if (finalUrl.protocol !== 'https:' && !(finalUrl.protocol === 'http:' && finalLoopback)) {
        throw new Error(`refused insecure redirected image URL protocol: ${finalUrl.protocol}`)
      }
      if (!finalLoopback && isDisallowedRemoteImageHost(finalUrl.hostname)) {
        throw new Error(`refused redirected image download from private host: ${finalUrl.hostname}`)
      }
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('refused')) throw error
    }
  }
  if (!download.ok) throw new ImageGenHttpError(download.status, await download.text())
  const declaredLength = Number(download.headers.get('content-length') ?? '0')
  if (Number.isFinite(declaredLength) && declaredLength > MAX_DOWNLOADED_IMAGE_BYTES) {
    throw new Error(`downloaded image exceeds ${MAX_DOWNLOADED_IMAGE_BYTES} byte limit`)
  }
  let data: Buffer
  if (download.body && typeof download.body.getReader === 'function') {
    const reader = download.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > MAX_DOWNLOADED_IMAGE_BYTES) {
        await reader.cancel().catch(() => undefined)
        throw new Error(`downloaded image exceeds ${MAX_DOWNLOADED_IMAGE_BYTES} byte limit`)
      }
      chunks.push(value)
    }
    data = Buffer.concat(chunks)
  } else {
    data = Buffer.from(await download.arrayBuffer())
    if (data.byteLength > MAX_DOWNLOADED_IMAGE_BYTES) {
      throw new Error(`downloaded image exceeds ${MAX_DOWNLOADED_IMAGE_BYTES} byte limit`)
    }
  }
  const mimeType = download.headers.get('content-type')?.split(';')[0]?.trim() || fallbackMimeType
  return { data, mimeType }
}

export class OpenAiCompatImageClient implements ImageGenClient {
  readonly id = 'openai-compat'
  private readonly baseUrl: string

  constructor(
    baseUrl: string,
    private readonly apiKey: string
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, '')
  }

  async generate(request: ImageGenRequest): Promise<GeneratedImage> {
    const isSeedream = /seedream/i.test(request.model) || /volces\.com/i.test(this.baseUrl)
    const effectiveSize = request.size ?? (isSeedream ? SEEDREAM_2K_SIZES['1:1'] : undefined)
    const body = (includeResponseFormat: boolean) =>
      JSON.stringify({
        model: request.model,
        prompt: request.prompt,
        n: 1,
        ...(effectiveSize ? { size: effectiveSize } : {}),
        ...(isSeedream ? { watermark: false } : {}),
        ...(includeResponseFormat ? { response_format: isSeedream ? 'url' : 'b64_json' } : {})
      })
    return this.requestImage(
      openaiImageEndpointUrl(this.baseUrl, 'generations'),
      (includeResponseFormat) => ({
        headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
        body: body(includeResponseFormat)
      }),
      request
    )
  }

  async edit(request: ImageGenEditRequest): Promise<GeneratedImage> {
    const isSeedream = /seedream/i.test(request.model) || /volces\.com/i.test(this.baseUrl)
    if (isSeedream) {
      // Volcengine Ark Seedream performs image-to-image natively on JSON POST /images/generations
      // with `image` (single data URI or array of data URIs), NOT OpenAI multipart /images/edits.
      const encodedImages = request.images.map(
        (image) => `data:${image.mimeType};base64,${image.data.toString('base64')}`
      )
      const effectiveSize = request.size ?? SEEDREAM_2K_SIZES['1:1']
      const body = (includeResponseFormat: boolean) =>
        JSON.stringify({
          model: request.model,
          prompt: request.prompt,
          image: encodedImages.length === 1 ? encodedImages[0] : encodedImages,
          n: 1,
          size: effectiveSize,
          watermark: false,
          ...(includeResponseFormat ? { response_format: 'url' } : {})
        })
      return this.requestImage(
        openaiImageEndpointUrl(this.baseUrl, 'generations'),
        (includeResponseFormat) => ({
          headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
          body: body(includeResponseFormat)
        }),
        request
      )
    }
    const buildForm = (includeResponseFormat: boolean) => {
      const form = new FormData()
      form.set('model', request.model)
      form.set('prompt', request.prompt)
      if (request.size) form.set('size', request.size)
      if (includeResponseFormat) form.set('response_format', 'b64_json')
      const field = request.images.length > 1 ? 'image[]' : 'image'
      for (const image of request.images) {
        form.append(field, new Blob([new Uint8Array(image.data)], { type: image.mimeType }), image.name)
      }
      return form
    }
    return this.requestImage(
      openaiImageEndpointUrl(this.baseUrl, 'edits'),
      (includeResponseFormat) => ({
        headers: { Authorization: `Bearer ${this.apiKey}` },
        body: buildForm(includeResponseFormat)
      }),
      request
    )
  }

  /**
   * POST with two compat fallbacks: providers that reject `response_format`
   * (e.g. gpt-image-1) get one retry without it, and providers that return a
   * URL instead of b64_json (e.g. SiliconFlow default) get a second download.
   */
  private async requestImage(
    url: string,
    init: (includeResponseFormat: boolean) => { headers: Record<string, string>; body: string | FormData },
    request: { timeoutMs: number; signal: AbortSignal }
  ): Promise<GeneratedImage> {
    const signal = withTimeout(request.signal, request.timeoutMs)
    const post = async (includeResponseFormat: boolean): Promise<Response> => {
      try {
        return await fetch(url, { method: 'POST', ...init(includeResponseFormat), signal })
      } catch (error) {
        throw imageFetchFailure(url, error, request)
      }
    }
    let response = await post(true)
    if (!response.ok && response.status >= 400 && response.status < 500) {
      const errorBody = await response.text()
      if (!/response_format/i.test(errorBody)) throw new ImageGenHttpError(response.status, errorBody)
      response = await post(false)
    }
    if (!response.ok) {
      throw new ImageGenHttpError(response.status, await response.text())
    }
    const payload = (await response.json()) as ImagesApiPayload
    const entry = payload.data?.[0]
    if (entry?.b64_json) {
      return { data: Buffer.from(entry.b64_json, 'base64'), mimeType: 'image/png' }
    }
    if (entry?.url) {
      return downloadRemoteGeneratedImage(entry.url, signal, request, 'image/png')
    }
    throw new Error('image provider returned no image data')
  }
}

export class MiniMaxImageClient implements ImageGenClient {
  readonly id = 'minimax-image'
  private readonly endpointUrl: string

  constructor(
    baseUrl: string,
    private readonly apiKey: string
  ) {
    this.endpointUrl = minimaxImageGenerationUrl(baseUrl)
  }

  async generate(request: ImageGenRequest): Promise<GeneratedImage> {
    return this.requestImage({
      model: request.model,
      prompt: request.prompt,
      ...minimaxSizeOrAspectFields(request.size, request.aspectRatio),
      prompt_optimizer: false,
      response_format: 'base64',
      n: 1
    }, request)
  }

  async edit(request: ImageGenEditRequest): Promise<GeneratedImage> {
    return this.requestImage({
      model: request.model,
      prompt: request.prompt,
      ...minimaxSizeOrAspectFields(request.size, request.aspectRatio),
      prompt_optimizer: false,
      subject_reference: request.images.map((image) => ({
        type: 'character',
        image_file: `data:${image.mimeType};base64,${image.data.toString('base64')}`
      })),
      response_format: 'base64',
      n: 1
    }, request)
  }

  private async requestImage(
    body: Record<string, unknown>,
    request: { timeoutMs: number; signal: AbortSignal }
  ): Promise<GeneratedImage> {
    const signal = withTimeout(request.signal, request.timeoutMs)
    let response: Response
    try {
      response = await fetch(this.endpointUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(body),
        signal
      })
    } catch (error) {
      throw imageFetchFailure(this.endpointUrl, error, request)
    }
    const text = await response.text()
    if (!response.ok) throw new ImageGenHttpError(response.status, text)
    let payload: MiniMaxImagePayload
    try {
      payload = JSON.parse(text) as MiniMaxImagePayload
    } catch {
      throw new Error('MiniMax image provider returned invalid JSON')
    }
    const statusCode = payload.base_resp?.status_code
    if (typeof statusCode === 'number' && statusCode !== 0) {
      const msg = payload.base_resp?.status_msg ?? 'unknown error'
      if ('subject_reference' in body && /subject_reference|face|character|not support|unsupported|invalid.*reference/i.test(msg)) {
        throw new ImageGenHttpError(
          501,
          `MiniMax image-01 subject_reference only supports human portrait faces (${statusCode}: ${msg}). For architecture/landscape/product photo-to-poster redesign, switch to Doubao Seedream, Qwen-Image/Wan, or Gemini Nano Banana in Settings → Image Generation.`
        )
      }
      throw new Error(`MiniMax image provider failed (${statusCode}): ${msg}`)
    }
    const b64 = payload.data?.image_base64?.[0]
    if (b64) {
      return { data: Buffer.from(b64, 'base64'), mimeType: 'image/jpeg' }
    }
    const imageUrl = payload.data?.image_urls?.[0]
    if (imageUrl) {
      return downloadRemoteGeneratedImage(imageUrl, signal, request, 'image/jpeg')
    }
    throw new Error('MiniMax image provider returned no image data')
  }
}

export class DashScopeImageClient implements ImageGenClient {
  readonly id = 'dashscope-image'
  private readonly endpointUrl: string

  constructor(
    baseUrl: string,
    private readonly apiKey: string
  ) {
    this.endpointUrl = dashscopeImageGenerationUrl(baseUrl)
  }

  async generate(request: ImageGenRequest): Promise<GeneratedImage> {
    return this.requestImage(
      [{ text: request.prompt }],
      request
    )
  }

  async edit(request: ImageGenEditRequest): Promise<GeneratedImage> {
    const content: Record<string, string>[] = request.images.map((image) => ({
      image: `data:${image.mimeType};base64,${image.data.toString('base64')}`
    }))
    content.push({ text: request.prompt })
    return this.requestImage(content, request)
  }

  private async requestImage(
    content: Record<string, string>[],
    request: ImageGenRequest
  ): Promise<GeneratedImage> {
    const signal = withTimeout(request.signal, request.timeoutMs)
    const size = dashscopeSizeString(request.size, request.aspectRatio, request.imageSize)
    const isQwen = /^qwen-image/i.test(request.model.trim())
    const parameters: Record<string, unknown> = {
      ...(size ? { size } : {}),
      watermark: false,
      ...(isQwen ? { prompt_extend: false } : {})
    }
    const payloadBody = {
      model: request.model,
      input: {
        messages: [{ role: 'user', content }]
      },
      parameters
    }
    let response: Response
    try {
      response = await fetch(this.endpointUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payloadBody),
        signal
      })
    } catch (error) {
      throw imageFetchFailure(this.endpointUrl, error, request)
    }
    const text = await response.text()
    if (!response.ok) throw new ImageGenHttpError(response.status, text)
    let payload: DashScopeImagePayload
    try {
      payload = JSON.parse(text) as DashScopeImagePayload
    } catch {
      throw new Error('DashScope image provider returned invalid JSON')
    }
    const errorCode = payload.code || payload.output?.code
    if (errorCode) {
      const msg = payload.message || payload.output?.message || errorCode
      throw new Error(`DashScope image provider failed (${errorCode}): ${msg}`)
    }
    const choices = payload.output?.choices ?? []
    for (const choice of choices) {
      const parts = choice.message?.content ?? []
      for (const part of parts) {
        const rawImage = typeof part.image === 'string' ? part.image.trim() : ''
        if (!rawImage) continue
        const dataUriMatch = rawImage.match(/^data:([^;,]+);base64,(.+)$/is)
        if (dataUriMatch) {
          return {
            data: Buffer.from(dataUriMatch[2], 'base64'),
            mimeType: dataUriMatch[1].trim().toLowerCase() || 'image/png'
          }
        }
        return downloadRemoteGeneratedImage(rawImage, signal, request, 'image/png')
      }
    }
    throw new Error('DashScope image provider returned no image data')
  }
}

export class GeminiImageClient implements ImageGenClient {
  readonly id = 'gemini-image'
  private readonly baseUrl: string

  constructor(
    baseUrl: string,
    private readonly apiKey: string
  ) {
    this.baseUrl = baseUrl.trim().replace(/\/+$/, '')
  }

  async generate(request: ImageGenRequest): Promise<GeneratedImage> {
    return this.requestImage([{ text: request.prompt }], request)
  }

  async edit(request: ImageGenEditRequest): Promise<GeneratedImage> {
    const parts: Record<string, unknown>[] = request.images.map((image) => ({
      inlineData: {
        mimeType: image.mimeType,
        data: image.data.toString('base64')
      }
    }))
    parts.push({ text: request.prompt })
    return this.requestImage(parts, request)
  }

  private async requestImage(
    parts: Record<string, unknown>[],
    request: ImageGenRequest
  ): Promise<GeneratedImage> {
    const endpointUrl = geminiImageGenerationUrl(this.baseUrl, request.model)
    const signal = withTimeout(request.signal, request.timeoutMs)
    const aspectRatio = resolveGeminiAspectRatio(request.aspectRatio, request.size)
    const imageConfig: Record<string, string> = {}
    if (aspectRatio) imageConfig.aspectRatio = aspectRatio
    if (request.imageSize === '1K' || request.imageSize === '2K') {
      imageConfig.imageSize = request.imageSize
    }
    const body: Record<string, unknown> = {
      contents: [{ role: 'user', parts }],
      generationConfig: {
        responseModalities: ['TEXT', 'IMAGE'],
        ...(Object.keys(imageConfig).length > 0 ? { imageConfig } : {})
      }
    }
    let response: Response
    try {
      response = await fetch(endpointUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': this.apiKey
        },
        body: JSON.stringify(body),
        signal
      })
    } catch (error) {
      throw imageFetchFailure(endpointUrl, error, request)
    }
    const text = await response.text()
    if (!response.ok) throw new ImageGenHttpError(response.status, text)
    let payload: GeminiImagePayload
    try {
      payload = JSON.parse(text) as GeminiImagePayload
    } catch {
      throw new Error('Gemini image provider returned invalid JSON')
    }
    if (payload.error) {
      throw new Error(`Gemini image provider failed (${payload.error.code ?? 'error'}): ${payload.error.message ?? 'unknown error'}`)
    }
    for (const candidate of payload.candidates ?? []) {
      for (const part of candidate.content?.parts ?? []) {
        const inline = part.inlineData ?? (part.inline_data ? { mimeType: part.inline_data.mime_type, data: part.inline_data.data } : undefined)
        if (inline?.data) {
          return {
            data: Buffer.from(inline.data, 'base64'),
            mimeType: inline.mimeType || 'image/png'
          }
        }
      }
    }
    const finishReason = payload.candidates?.[0]?.finishReason
    throw new Error(
      finishReason
        ? `Gemini image provider returned no image data (finishReason: ${finishReason})`
        : 'Gemini image provider returned no image data'
    )
  }
}

export function dashscopeImageGenerationUrl(baseUrl: string): string {
  const normalized = baseUrl.trim().replace(/\/+$/, '')
  const path = '/api/v1/services/aigc/multimodal-generation/generation'
  if (!normalized) return `https://dashscope.aliyuncs.com${path}`
  if (/\/generation$/i.test(normalized)) return normalized
  const stripped = normalized
    .replace(/\/compatible-mode\/v1$/i, '')
    .replace(/\/api\/v1$/i, '')
    .replace(/\/+$/, '')
  return `${stripped}${path}`
}

export function geminiImageGenerationUrl(baseUrl: string, model: string): string {
  const normalized = baseUrl.trim().replace(/\/+$/, '') || 'https://generativelanguage.googleapis.com'
  const cleanModel = model.trim().replace(/^models\//i, '')
  if (/:generateContent$/i.test(normalized)) return normalized
  const stripped = normalized
    .replace(/\/v1beta\/openai$/i, '')
    .replace(/\/openai$/i, '')
    .replace(/\/v1beta$/i, '')
    .replace(/\/+$/, '')
  return `${stripped}/v1beta/models/${encodeURIComponent(cleanModel)}:generateContent`
}

function dashscopeSizeString(
  size: string | undefined,
  aspectRatio: string | undefined,
  imageSize: string | undefined
): string {
  const match = size?.trim().match(/^(\d+)[x*](\d+)$/i)
  if (match) return `${match[1]}*${match[2]}`
  const table = imageSize === '2K' ? DASHSCOPE_2K_SIZES : DASHSCOPE_1K_SIZES
  const fallback = table[aspectRatio ?? '1:1'] ?? table['1:1']
  return fallback.replace('x', '*')
}

function resolveGeminiAspectRatio(
  aspectRatio: string | undefined,
  size: string | undefined
): string | undefined {
  if (aspectRatio && ASPECT_RATIOS.has(aspectRatio)) return aspectRatio
  const match = size?.trim().match(/^(\d+)x(\d+)$/i)
  if (!match) return undefined
  const w = Number(match[1])
  const h = Number(match[2])
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return undefined
  const ratio = w / h
  let best: string | undefined
  let bestDiff = Infinity
  for (const candidate of ASPECT_RATIOS) {
    const [cw, ch] = candidate.split(':').map(Number)
    const diff = Math.abs(ratio - cw / ch)
    if (diff < bestDiff) {
      bestDiff = diff
      best = candidate
    }
  }
  return best
}

function minimaxImageGenerationUrl(baseUrl: string): string {
  const normalized = baseUrl.trim().replace(/\/+$/, '')
  const lower = normalized.toLowerCase()
  if (!normalized) return '/v1/image_generation'
  if (lower.endsWith('/v1/image_generation') || lower.endsWith('/image_generation')) return normalized
  if (lower.endsWith('/v1')) return `${normalized}/image_generation`
  return `${normalized}/v1/image_generation`
}

function minimaxSizeOrAspectFields(
  size: string | undefined,
  aspectRatio: string | undefined
): Record<string, number | string> {
  const match = size?.trim().match(/^(\d+)x(\d+)$/)
  if (match) {
    const rawW = Number(match[1])
    const rawH = Number(match[2])
    if (Number.isFinite(rawW) && Number.isFinite(rawH)) {
      const clampEdge = (n: number) => Math.max(512, Math.min(2048, Math.round(n / 8) * 8))
      return { width: clampEdge(rawW), height: clampEdge(rawH) }
    }
  }
  if (aspectRatio && ASPECT_RATIOS.has(aspectRatio)) {
    return { aspect_ratio: aspectRatio }
  }
  return {}
}

function withTimeout(signal: AbortSignal, timeoutMs: number): AbortSignal {
  return AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
}

function telemetry(startedAt: number, provider: string): Record<string, unknown> {
  return { provider, durationMs: Date.now() - startedAt }
}

function toolError(code: string, message: string, toolTelemetry?: Record<string, unknown>): { output: unknown; isError: true } {
  return {
    output: {
      error: { code, message },
      ...(toolTelemetry ? { telemetry: toolTelemetry } : {})
    },
    isError: true
  }
}

function pickString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
