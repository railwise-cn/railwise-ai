import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import type { DesignDocumentV1 } from '../../shared/design-document'
import type { DesignWriteAssetPayload, DesignWriteAssetResult } from '../../shared/design-write'
import type { EngineeringScaleDenominator } from '../../shared/survey-design-symbols'
import {
  computeSurveyPointManifestSha256,
  extractSurveyPointManifest,
  formatDesignFigureManifestMarker,
  formatDesignFigureManifestSidecarPath,
  parseDesignFigureManifestMarker,
  parseSurveyPointManifest,
  type DesignFigureManifestMarker,
  type SurveyPointManifestV1
} from '../../shared/survey-point-manifest'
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
const MAX_POINT_MANIFEST_BYTES = 4 * 1024 * 1024
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const SAFE_DESIGN_DOC_ID_RE = /^[A-Za-z0-9_-]{1,160}$/

export type DesignWriteAssetFormat = 'png' | 'svg'

export type DesignWriteAssetServicePayload = DesignWriteAssetPayload & {
  format?: DesignWriteAssetFormat
  /** Optional Design document for automatic SurveyPointManifest extraction. */
  designDocument?: DesignDocumentV1
  /** Optional Design document id to load from `.workwise/design/<id>.json` when `designDocument` is omitted. */
  designDocumentId?: string
  /** Optional page selector when exporting a single page from a multi-page Design document. */
  designPageId?: string
  designPageIndex?: number
  /** Optional pre-extracted manifest (re-bound to the written figure path). */
  pointManifest?: SurveyPointManifestV1
  /** Optional engineering scale denominator for metric coordinate projection. */
  scaleDenominator?: EngineeringScaleDenominator
  coordOrigin?: { northM?: number; eastM?: number }
}

export type DesignWriteAssetServiceResult =
  | (Extract<DesignWriteAssetResult, { ok: true }> & {
      manifestPath?: string
      manifestMarkdownPath?: string
      manifestSha256?: string
      pointCount?: number
      figureMarker?: string
    })
  | Extract<DesignWriteAssetResult, { ok: false }>

export type LinkedFigurePointManifestEntry = {
  marker: DesignFigureManifestMarker
  figurePath?: string
  manifestPath: string
  resolvedManifestPath?: string
  status: 'loaded' | 'missing' | 'invalid' | 'unsafe'
  manifest?: SurveyPointManifestV1
  sha256Mismatch?: boolean
  error?: string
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

async function loadDesignDocumentForManifest(
  workspaceRoot: string,
  designDocumentId: string
): Promise<DesignDocumentV1 | null> {
  const trimmed = designDocumentId.trim()
  if (!SAFE_DESIGN_DOC_ID_RE.test(trimmed)) return null
  try {
    const docPath = await resolveTargetPathWithinWorkspace(
      join('.workwise', 'design', `${trimmed}.json`),
      workspaceRoot
    )
    const info = await lstat(docPath)
    if (info.isSymbolicLink() || !info.isFile() || info.size <= 0 || info.size > MAX_DESIGN_ASSET_BYTES) {
      return null
    }
    const parsed = JSON.parse(await readFile(docPath, 'utf8')) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const doc = parsed as DesignDocumentV1
    if (typeof doc.id !== 'string' || !Array.isArray(doc.pages)) return null
    return doc
  } catch {
    return null
  }
}

async function resolveManifestForExport(
  payload: DesignWriteAssetServicePayload,
  workspaceRoot: string,
  markdownPath: string
): Promise<SurveyPointManifestV1 | null> {
  if (payload.pointManifest) {
    const normalized = parseSurveyPointManifest(payload.pointManifest)
    if (!normalized || normalized.points.length === 0) return null
    const rebound = {
      schemaVersion: 1 as const,
      sourceDesignDocumentId: normalized.sourceDesignDocumentId,
      sourceFigurePath: markdownPath,
      points: normalized.points,
      countByCategory: normalized.countByCategory
    }
    return {
      ...rebound,
      generatedAt: normalized.generatedAt,
      sha256: computeSurveyPointManifestSha256(rebound)
    }
  }

  let doc: DesignDocumentV1 | null = payload.designDocument ?? null
  if (!doc && payload.designDocumentId) {
    doc = await loadDesignDocumentForManifest(workspaceRoot, payload.designDocumentId)
  }
  if (!doc) return null

  const manifest = extractSurveyPointManifest(doc, {
    sourceFigurePath: markdownPath,
    ...(payload.designPageId !== undefined ? { pageId: payload.designPageId } : {}),
    ...(payload.designPageIndex !== undefined ? { pageIndex: payload.designPageIndex } : {}),
    ...(payload.scaleDenominator !== undefined ? { scaleDenominator: payload.scaleDenominator } : {}),
    ...(payload.coordOrigin !== undefined ? { coordOrigin: payload.coordOrigin } : {})
  })
  return manifest.points.length > 0 ? manifest : null
}

export async function saveDesignAssetToWrite(
  payload: DesignWriteAssetServicePayload
): Promise<DesignWriteAssetServiceResult> {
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

    const markdownPath = normalizePathSeparators(relative(dirname(currentFilePath), targetPath))
    const manifest = await resolveManifestForExport(payload, workspaceRoot, markdownPath)
    let manifestPath: string | undefined
    let manifestMarkdownPath: string | undefined
    let manifestSha256: string | undefined
    let pointCount: number | undefined
    let figureMarker: string | undefined

    if (manifest && manifest.points.length > 0) {
      const sidecarTarget = await resolveTargetPathWithinWorkspace(
        formatDesignFigureManifestSidecarPath(targetPath),
        workspaceRoot
      )
      await recheckContainedParent(workspaceRoot, sidecarTarget)
      const sidecarBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
      await atomicWriteFile(sidecarTarget, sidecarBytes, {
        beforeReplace: () => recheckContainedParent(workspaceRoot, sidecarTarget)
      })
      manifestPath = sidecarTarget
      manifestMarkdownPath = normalizePathSeparators(relative(dirname(currentFilePath), sidecarTarget))
      manifestSha256 = manifest.sha256
      pointCount = manifest.points.length
      figureMarker = formatDesignFigureManifestMarker({
        docId: manifest.sourceDesignDocumentId,
        page: payload.designPageId,
        figurePath: markdownPath,
        manifestPath: manifestMarkdownPath,
        sha256: manifest.sha256,
        pointCount: manifest.points.length
      })
    }

    return {
      ok: true,
      path: targetPath,
      markdownPath,
      createdAt: new Date().toISOString(),
      ...(manifestPath ? { manifestPath } : {}),
      ...(manifestMarkdownPath ? { manifestMarkdownPath } : {}),
      ...(manifestSha256 ? { manifestSha256 } : {}),
      ...(pointCount !== undefined ? { pointCount } : {}),
      ...(figureMarker ? { figureMarker } : {})
    }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

/**
 * Loads all linked `SurveyPointManifestV1` sidecar files referenced by
 * `<!-- design-figure:... -->` (and backward-compatible `<!-- railwise-design-ref:... -->`)
 * markers in a Writing document so `WriteDocumentToolsPanel` and Survey import
 * can reconcile placed drawing points against scheme prose and build initial ledgers.
 */
export async function readFigurePointManifestsForDocument(
  documentPath: string,
  workspaceRoot: string,
  markdown: string
): Promise<LinkedFigurePointManifestEntry[]> {
  const resolvedWorkspaceRoot = resolve(expandHomePath(workspaceRoot))
  const resolvedDocPath = await resolveOpenTargetPath(documentPath, resolvedWorkspaceRoot, {
    allowBasenameFallback: false
  })
  const docDir = dirname(resolvedDocPath)
  const markers = parseDesignFigureManifestMarker(markdown)
  const results: LinkedFigurePointManifestEntry[] = []
  const seenKeys = new Set<string>()

  for (const marker of markers) {
    if (!marker.manifestPath) continue
    const dedupeKey = `${marker.manifestPath}::${marker.figurePath ?? ''}`
    if (seenKeys.has(dedupeKey)) continue
    seenKeys.add(dedupeKey)

    let resolvedManifestPath: string
    try {
      const candidate = resolve(docDir, marker.manifestPath)
      resolvedManifestPath = await resolveTargetPathWithinWorkspace(candidate, resolvedWorkspaceRoot)
    } catch (error) {
      results.push({
        marker,
        ...(marker.figurePath ? { figurePath: marker.figurePath } : {}),
        manifestPath: marker.manifestPath,
        status: 'unsafe',
        error: error instanceof Error ? error.message : String(error)
      })
      continue
    }

    let statInfo: Awaited<ReturnType<typeof lstat>>
    try {
      statInfo = await lstat(resolvedManifestPath)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT') {
        // Legacy markers without an explicit manifest attribute silently skip absent sidecars.
        if (marker.hasExplicitManifest) {
          results.push({
            marker,
            ...(marker.figurePath ? { figurePath: marker.figurePath } : {}),
            manifestPath: marker.manifestPath,
            resolvedManifestPath,
            status: 'missing',
            error: `Referenced point manifest not found: ${marker.manifestPath}`
          })
        }
        continue
      }
      results.push({
        marker,
        ...(marker.figurePath ? { figurePath: marker.figurePath } : {}),
        manifestPath: marker.manifestPath,
        resolvedManifestPath,
        status: 'invalid',
        error: error instanceof Error ? error.message : String(error)
      })
      continue
    }

    if (statInfo.isSymbolicLink() || !statInfo.isFile()) {
      results.push({
        marker,
        ...(marker.figurePath ? { figurePath: marker.figurePath } : {}),
        manifestPath: marker.manifestPath,
        resolvedManifestPath,
        status: 'unsafe',
        error: 'Point manifest must be a regular file inside the workspace.'
      })
      continue
    }

    if (statInfo.size <= 0 || statInfo.size > MAX_POINT_MANIFEST_BYTES) {
      results.push({
        marker,
        ...(marker.figurePath ? { figurePath: marker.figurePath } : {}),
        manifestPath: marker.manifestPath,
        resolvedManifestPath,
        status: 'invalid',
        error: 'Point manifest file is empty or exceeds the 4 MiB limit.'
      })
      continue
    }

    try {
      const parsedJson = JSON.parse(await readFile(resolvedManifestPath, 'utf8')) as unknown
      const manifest = parseSurveyPointManifest(parsedJson)
      if (!manifest) {
        results.push({
          marker,
          ...(marker.figurePath ? { figurePath: marker.figurePath } : {}),
          manifestPath: marker.manifestPath,
          resolvedManifestPath,
          status: 'invalid',
          error: 'Point manifest failed SurveyPointManifestV1 schema validation.'
        })
        continue
      }
      const sha256Mismatch = Boolean(
        marker.sha256 && marker.sha256.toLowerCase() !== manifest.sha256.toLowerCase()
      )
      results.push({
        marker,
        ...(marker.figurePath ? { figurePath: marker.figurePath } : {}),
        manifestPath: marker.manifestPath,
        resolvedManifestPath,
        status: 'loaded',
        manifest,
        sha256Mismatch
      })
    } catch (error) {
      results.push({
        marker,
        ...(marker.figurePath ? { figurePath: marker.figurePath } : {}),
        manifestPath: marker.manifestPath,
        resolvedManifestPath,
        status: 'invalid',
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }

  return results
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
