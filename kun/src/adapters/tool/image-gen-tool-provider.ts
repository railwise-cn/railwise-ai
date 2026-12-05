import { randomBytes } from 'node:crypto'
import { lstat, mkdir, readFile, realpath } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import type { KunCapabilitiesConfig } from '../../contracts/capabilities.js'
import type { AttachmentStore } from '../../attachments/attachment-store.js'
import { detectImage } from '../../attachments/attachment-store.js'
import type { CapabilityToolProvider } from './capability-registry.js'
import { LocalToolHost } from './local-tool-host.js'
import { resolveWorkspacePath } from './builtin-tool-utils.js'
import { atomicWriteFile } from '../file/atomic-write.js'

const GENERATED_IMAGE_DIR = '.workwise/images'
const MAX_REFERENCE_IMAGE_BYTES = 10 * 1024 * 1024
const MAX_DOWNLOADED_IMAGE_BYTES = 25 * 1024 * 1024
const REFERENCE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])
const ASPECT_RATIOS = new Set(['1:1', '4:3', '3:4', '16:9', '9:16', '3:2', '2:3', '21:9'])
const SIZE_TIERS: Record<string, number> = { '1K': 1024, '2K': 2048 }
const SIZE_STEP = 64
const MIN_EDGE = 256

export type GeneratedImage = { data: Buffer; mimeType: string }

export type ImageGenRequest = {
  prompt: string
  model: string
  size?: string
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

  const tool = LocalToolHost.defineTool({
    name: 'generate_image',
    description: [
      'Generate an image from a text prompt using the configured image provider.',
      'Optionally pass reference_image_paths (image files inside the workspace) to guide the result (image-to-image).',
      `The generated image is saved under ${GENERATED_IMAGE_DIR}/ in the workspace and returned as an inline attachment preview.`,
      'Generates exactly one image per call; call again for variations.'
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Detailed description of the image to generate' },
        aspect_ratio: { type: 'string', enum: [...ASPECT_RATIOS] },
        image_size: { type: 'string', enum: Object.keys(SIZE_TIERS), description: 'Resolution tier, defaults to 1K' },
        reference_image_paths: {
          type: 'array',
          items: { type: 'string' },
          maxItems: config.maxReferenceImages,
          description: 'Workspace-relative paths of reference images for image-to-image guidance'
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

      const references = await collectReferenceImages(
        args.reference_image_paths,
        context.workspace,
        config.maxReferenceImages
      )
      if ('error' in references) return references.error

      const endpoint = references.images.length > 0 ? 'edits' : 'generations'
      let image: GeneratedImage
      try {
        const request = {
          prompt,
          model,
          ...(size && size !== 'auto' ? { size } : {}),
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
          warnings,
          telemetry: telemetry(startedAt, client.id)
        }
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
  maxCount: number
): Promise<ReferenceImages | ReferenceError> {
  if (value === undefined || value === null) return { images: [] }
  if (!Array.isArray(value)) {
    return { error: toolError('invalid_reference_path', 'reference_image_paths must be an array of strings') }
  }
  const paths = value.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
  if (paths.length > maxCount) {
    return { error: toolError('invalid_reference_path', `at most ${maxCount} reference images are allowed`) }
  }
  const images: ReferenceImages['images'] = []
  let canonicalWorkspace: string
  try {
    canonicalWorkspace = await realpath(resolve(workspace))
  } catch {
    return { error: toolError('invalid_reference_path', 'workspace root is unavailable') }
  }
  for (const rawPath of paths) {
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

export function createImageGenClient(config: {
  protocol?: string
  baseUrl?: string
  apiKey?: string
}): ImageGenClient {
  if (config.protocol === 'minimax-image') {
    return new MiniMaxImageClient(config.baseUrl!, config.apiKey!)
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
    const body = (includeResponseFormat: boolean) =>
      JSON.stringify({
        model: request.model,
        prompt: request.prompt,
        n: 1,
        ...(request.size ? { size: request.size } : {}),
        ...(includeResponseFormat ? { response_format: 'b64_json' } : {})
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
      ...minimaxSizeFields(request.size),
      response_format: 'base64',
      n: 1
    }, request)
  }

  async edit(request: ImageGenEditRequest): Promise<GeneratedImage> {
    return this.requestImage({
      model: request.model,
      prompt: request.prompt,
      ...minimaxSizeFields(request.size),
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
      if ('subject_reference' in body && /subject_reference|not support|unsupported|invalid.*reference/i.test(msg)) {
        throw new ImageGenHttpError(501, `MiniMax subject_reference unsupported (${statusCode}): ${msg}`)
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

function minimaxImageGenerationUrl(baseUrl: string): string {
  const normalized = baseUrl.trim().replace(/\/+$/, '')
  const lower = normalized.toLowerCase()
  if (!normalized) return '/v1/image_generation'
  if (lower.endsWith('/v1/image_generation') || lower.endsWith('/image_generation')) return normalized
  if (lower.endsWith('/v1')) return `${normalized}/image_generation`
  return `${normalized}/v1/image_generation`
}

function minimaxSizeFields(size: string | undefined): Record<string, number> {
  const match = size?.trim().match(/^(\d+)x(\d+)$/)
  if (!match) return {}
  const width = Number(match[1])
  const height = Number(match[2])
  if (!Number.isFinite(width) || !Number.isFinite(height)) return {}
  return { width, height }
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
