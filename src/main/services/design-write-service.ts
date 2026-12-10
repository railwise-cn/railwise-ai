import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import type { DesignWriteAssetPayload, DesignWriteAssetResult } from '../../shared/design-write'
import { recheckContainedParent } from './canonical-containment'
import { atomicWriteFile } from './durable-file'
import {
  expandHomePath,
  normalizePathSeparators,
  resolveOpenTargetPath,
  resolveTargetPathWithinWorkspace
} from './workspace-paths'

const DESIGN_IMAGE_DIRECTORY = 'img'
const MAX_DESIGN_ASSET_BYTES = 12 * 1024 * 1024
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

export type DesignWriteAssetFormat = 'png' | 'svg'

export type DesignWriteAssetServicePayload = DesignWriteAssetPayload & {
  format?: DesignWriteAssetFormat
}

/**
 * Sanitizes an exported SVG string before writing it into a Write workspace:
 * removes <script>, active embedded tags, inline on* event handlers, and
 * executable javascript:/vbscript:/data:text/html URIs.
 */
export function sanitizeDesignSvgForWrite(rawSvg: string): string {
  let sanitized = rawSvg.split('\0').join('')
  let previous = ''
  // Loop until fixed point to defeat nested tag/attribute smuggling (e.g. <scr<script>ipt>).
  while (sanitized !== previous) {
    previous = sanitized
    sanitized = sanitized
      .replace(/<\s*script\b[^>]*>[\s\S]*?<\s*\/\s*script\s*>/gi, '')
      .replace(/<\s*script\b[^>]*\/\s*>/gi, '')
      .replace(/<\s*foreignObject\b[^>]*>[\s\S]*?<\s*\/\s*foreignObject\s*>/gi, '')
      .replace(/<\s*(?:iframe|object|embed|applet)\b[^>]*>[\s\S]*?<\s*\/\s*(?:iframe|object|embed|applet)\s*>/gi, '')
      .replace(/<\s*(?:iframe|object|embed|applet)\b[^>]*\/\s*>/gi, '')
      .replace(/\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s/>]+)/gi, '')
      .replace(
        /\s+(?:xlink:)?(?:href|src)\s*=\s*(?:"\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^"]*"|'\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^']*')/gi,
        ''
      )
  }
  return sanitized
}

function isValidSvgMarkup(content: string): boolean {
  const trimmed = content.trim()
  if (!trimmed) return false
  const withoutProlog = trimmed
    .replace(/^<\?xml\b[^>]*\?>\s*/i, '')
    .replace(/^(?:<!--[\s\S]*?-->\s*)+/g, '')
    .replace(/^<!DOCTYPE\s+svg\b[^>]*>\s*/i, '')
    .trim()
  return /^<svg\b[^>]*>/i.test(withoutProlog) && /<\/svg\s*>\s*$/i.test(withoutProlog)
}

function resolveAssetFormat(payload: DesignWriteAssetServicePayload): DesignWriteAssetFormat {
  if (payload.format === 'svg' || payload.format === 'png') return payload.format
  return payload.fileName.trim().toLowerCase().endsWith('.svg') ? 'svg' : 'png'
}

export async function saveDesignAssetToWrite(
  payload: DesignWriteAssetServicePayload
): Promise<DesignWriteAssetResult> {
  try {
    const workspaceRoot = resolve(expandHomePath(payload.workspaceRoot))
    const currentFilePath = await resolveOpenTargetPath(
      payload.currentFilePath,
      workspaceRoot,
      { allowBasenameFallback: false }
    )
    const format = resolveAssetFormat(payload)
    const rawBuffer = Buffer.from(payload.dataBase64, 'base64')
    if (rawBuffer.length === 0 || rawBuffer.length > MAX_DESIGN_ASSET_BYTES) {
      return {
        ok: false,
        message:
          format === 'svg'
            ? 'Design SVG is empty or exceeds the 12 MiB limit.'
            : 'Design PNG is empty or exceeds the 12 MiB limit.'
      }
    }

    let outputBytes: Buffer
    if (format === 'svg') {
      const decodedSvg = rawBuffer.toString('utf8')
      if (!isValidSvgMarkup(decodedSvg)) {
        return { ok: false, message: 'Design output is not a valid SVG image.' }
      }
      const sanitizedSvg = sanitizeDesignSvgForWrite(decodedSvg)
      if (!isValidSvgMarkup(sanitizedSvg)) {
        return { ok: false, message: 'Design output is not a valid SVG image.' }
      }
      outputBytes = Buffer.from(sanitizedSvg, 'utf8')
      if (outputBytes.length === 0 || outputBytes.length > MAX_DESIGN_ASSET_BYTES) {
        return { ok: false, message: 'Design SVG is empty or exceeds the 12 MiB limit.' }
      }
    } else {
      if (
        rawBuffer.length < PNG_SIGNATURE.length ||
        !rawBuffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
      ) {
        return { ok: false, message: 'Design output is not a valid PNG image.' }
      }
      outputBytes = rawBuffer
    }

    const extension = format === 'svg' ? '.svg' : '.png'
    const imageDir = await resolveTargetPathWithinWorkspace(DESIGN_IMAGE_DIRECTORY, workspaceRoot)
    await mkdir(imageDir, { recursive: true })
    const safeStem = designImageStem(payload.fileName)
    const targetPath = await resolveTargetPathWithinWorkspace(
      join(imageDir, `${safeStem}-${randomUUID().slice(0, 8)}${extension}`),
      workspaceRoot
    )
    await recheckContainedParent(workspaceRoot, targetPath)
    await atomicWriteFile(targetPath, outputBytes, {
      beforeReplace: () => recheckContainedParent(workspaceRoot, targetPath)
    })

    return {
      ok: true,
      path: targetPath,
      markdownPath: normalizePathSeparators(relative(dirname(currentFilePath), targetPath)),
      createdAt: new Date().toISOString()
    }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

function designImageStem(fileName: string): string {
  const base = basename(fileName).replace(/\.(?:png|svg)$/i, '')
  const stem = base
    .normalize('NFKC')
    .replace(/[<>:"/\\|?*]/g, '-')
    .split('')
    .map((character) => character.charCodeAt(0) < 32 ? '-' : character)
    .join('')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 96)
  return stem || 'design'
}
