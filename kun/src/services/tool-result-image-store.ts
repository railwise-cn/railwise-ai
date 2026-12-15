import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { ToolResultImageRef } from '../contracts/items.js'

export type AllowedToolImageMimeType = ToolResultImageRef['mimeType']

export type RawToolImageInput = {
  dataBase64: string
  mimeType?: string
  label?: string
}

const DEFAULT_MAX_IMAGE_BYTES = 6 * 1024 * 1024
const DEFAULT_MAX_IMAGES_PER_RESULT = 4
const MAX_HYDRATE_BYTES = 8 * 1024 * 1024

const MIME_TO_EXT: Record<AllowedToolImageMimeType, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif'
}

const DATA_URI_RE = /^data:([^;,]+);base64,(.*)$/is

function normalizeMimeType(value: string | undefined): AllowedToolImageMimeType | null {
  const raw = value?.trim().toLowerCase() ?? ''
  if (raw === 'image/png') return 'image/png'
  if (raw === 'image/jpeg' || raw === 'image/jpg') return 'image/jpeg'
  if (raw === 'image/webp') return 'image/webp'
  if (raw === 'image/gif') return 'image/gif'
  return null
}

export function detectImageMimeFromBytes(bytes: Buffer): AllowedToolImageMimeType | null {
  if (bytes.length >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return 'image/png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (bytes.length >= 6 && bytes.subarray(0, 6).toString('ascii') === 'GIF89a' ||
      bytes.length >= 6 && bytes.subarray(0, 6).toString('ascii') === 'GIF87a') {
    return 'image/gif'
  }
  if (bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
    bytes.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp'
  }
  return null
}

export function sniffImageDimensions(
  bytes: Buffer,
  mimeType: AllowedToolImageMimeType
): { width?: number; height?: number } {
  if (mimeType === 'image/png' && bytes.length >= 24) {
    const width = bytes.readUInt32BE(16)
    const height = bytes.readUInt32BE(20)
    if (width > 0 && height > 0) return { width, height }
  }
  if (mimeType === 'image/gif' && bytes.length >= 10) {
    const width = bytes.readUInt16LE(6)
    const height = bytes.readUInt16LE(8)
    if (width > 0 && height > 0) return { width, height }
  }
  if (mimeType === 'image/jpeg' && bytes.length >= 4) {
    let offset = 2
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) break
      const marker = bytes[offset + 1]!
      if (marker === 0xd9 || marker === 0xda) break
      const length = bytes.readUInt16BE(offset + 2)
      if (length < 2 || offset + 2 + length > bytes.length) break
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        const height = bytes.readUInt16BE(offset + 5)
        const width = bytes.readUInt16BE(offset + 7)
        if (width > 0 && height > 0) return { width, height }
        break
      }
      offset += 2 + length
    }
  }
  if (mimeType === 'image/webp' && bytes.length >= 30) {
    const chunk = bytes.subarray(12, 16).toString('ascii')
    if (chunk === 'VP8X' && bytes.length >= 30) {
      const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16))
      const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16))
      if (width > 0 && height > 0) return { width, height }
    } else if (chunk === 'VP8 ' && bytes.length >= 30) {
      const width = bytes.readUInt16LE(26) & 0x3fff
      const height = bytes.readUInt16LE(28) & 0x3fff
      if (width > 0 && height > 0) return { width, height }
    } else if (chunk === 'VP8L' && bytes.length >= 25) {
      const bits = bytes.readUInt32LE(21)
      const width = (bits & 0x3fff) + 1
      const height = ((bits >> 14) & 0x3fff) + 1
      if (width > 0 && height > 0) return { width, height }
    }
  }
  return {}
}

function sanitizeSegment(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '')
  return cleaned.slice(0, 96) || 'default'
}

export async function persistToolResultImage(input: {
  dataDir: string
  threadId: string
  image: RawToolImageInput
  maxImageBytes?: number
}): Promise<ToolResultImageRef | null> {
  const maxBytes = Math.max(1, Math.floor(input.maxImageBytes ?? DEFAULT_MAX_IMAGE_BYTES))
  let rawBase64 = input.image.dataBase64.trim()
  let declaredMime = normalizeMimeType(input.image.mimeType)
  const dataUriMatch = DATA_URI_RE.exec(rawBase64)
  if (dataUriMatch) {
    declaredMime = normalizeMimeType(dataUriMatch[1]) ?? declaredMime
    rawBase64 = dataUriMatch[2]!.trim()
  }
  if (!rawBase64) return null
  // Fast pre-check before allocating decode buffer.
  if (rawBase64.length > Math.ceil((maxBytes * 4) / 3) + 64) return null
  const bytes = Buffer.from(rawBase64, 'base64')
  if (!bytes.length || bytes.length > maxBytes) return null
  const detectedMime = detectImageMimeFromBytes(bytes)
  const mimeType = detectedMime ?? declaredMime
  if (!mimeType) return null

  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const directory = resolve(join(input.dataDir, 'tool-images', sanitizeSegment(input.threadId)))
  await mkdir(directory, { recursive: true })
  const filePath = join(directory, `${sha256}.${MIME_TO_EXT[mimeType]}`)
  if (!existsSync(filePath)) {
    await writeFile(filePath, bytes, { mode: 0o600 })
  }
  const dims = sniffImageDimensions(bytes, mimeType)
  const label = input.image.label?.trim().slice(0, 240)
  return {
    path: filePath,
    mimeType,
    sha256,
    bytes: bytes.length,
    ...(dims.width ? { width: dims.width } : {}),
    ...(dims.height ? { height: dims.height } : {}),
    ...(label ? { label } : {})
  }
}

export async function extractAndPersistMcpImages(input: {
  dataDir: string
  threadId: string
  result: unknown
  maxImages?: number
  maxImageBytes?: number
}): Promise<{ sanitizedResult: unknown; images: ToolResultImageRef[] }> {
  const maxImages = Math.max(1, Math.min(8, input.maxImages ?? DEFAULT_MAX_IMAGES_PER_RESULT))
  if (!input.result || typeof input.result !== 'object' || Array.isArray(input.result)) {
    return { sanitizedResult: input.result, images: [] }
  }
  const record = input.result as Record<string, unknown>
  const content = record.content
  if (!Array.isArray(content)) {
    return { sanitizedResult: input.result, images: [] }
  }
  let changed = false
  const images: ToolResultImageRef[] = []
  const nextContent: unknown[] = []
  for (const entry of content) {
    if (
      entry &&
      typeof entry === 'object' &&
      !Array.isArray(entry) &&
      (entry as Record<string, unknown>).type === 'image' &&
      typeof (entry as Record<string, unknown>).data === 'string'
    ) {
      const block = entry as { type: 'image'; data: string; mimeType?: string; annotations?: unknown }
      changed = true
      if (images.length < maxImages) {
        const persisted = await persistToolResultImage({
          dataDir: input.dataDir,
          threadId: input.threadId,
          image: { dataBase64: block.data, mimeType: block.mimeType },
          maxImageBytes: input.maxImageBytes
        })
        if (persisted) {
          images.push(persisted)
          nextContent.push({
            type: 'image_ref',
            sha256: persisted.sha256,
            mimeType: persisted.mimeType,
            bytes: persisted.bytes,
            ...(persisted.width ? { width: persisted.width } : {}),
            ...(persisted.height ? { height: persisted.height } : {}),
            path: persisted.path
          })
          continue
        }
      }
      nextContent.push({
        type: 'image_omitted',
        mimeType: block.mimeType ?? 'unknown',
        reason: images.length >= maxImages ? 'image_limit_exceeded' : 'image_invalid_or_too_large'
      })
      continue
    }
    nextContent.push(entry)
  }
  if (!changed) return { sanitizedResult: input.result, images: [] }
  return {
    sanitizedResult: { ...record, content: nextContent },
    images
  }
}

export function hydrateToolResultImageDataUriSync(ref: ToolResultImageRef): string | null {
  try {
    if (!ref.path || !existsSync(ref.path)) return null
    const stats = statSync(ref.path)
    if (!stats.isFile() || stats.size <= 0 || stats.size > MAX_HYDRATE_BYTES) return null
    const bytes = readFileSync(ref.path)
    if (!bytes.length || bytes.length > MAX_HYDRATE_BYTES) return null
    return `data:${ref.mimeType};base64,${bytes.toString('base64')}`
  } catch {
    return null
  }
}
