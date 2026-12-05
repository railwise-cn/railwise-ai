import { readFile, stat } from 'node:fs/promises'
import { dirname, extname, posix, resolve } from 'node:path'
import JSZip from 'jszip'
import MarkdownIt from 'markdown-it'
import type {
  DocumentParseErrorCode,
  DocumentParseResultV1,
  DocumentParsingMode,
  DocumentQualityReasonV1,
  WorkspacePreviewResultV1
} from '../../shared/agent-workbench'
import { resolveContainedPath } from './canonical-containment'
import {
  DocumentEngineError,
  DocumentEngineService,
  sanitizeDocumentDiagnostic
} from './document-engine-service'
import {
  analyzePdfDocument,
  type PdfDocumentAnalysisV1
} from './pdf-document-service'
import { inspectOfficeArchive } from './office-archive-security'

const MAX_PREVIEW_BYTES = 200 * 1024 * 1024
const MAX_INLINE_BYTES = 20 * 1024 * 1024
const MAX_MARKDOWN_BYTES = 8 * 1024 * 1024
const MAX_SPREADSHEET_PREVIEW_ROWS = 100
const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp'
}

export class WorkspacePreviewService {
  private readonly active = new Map<string, AbortController>()

  constructor(
    private readonly documents: DocumentEngineService,
    private readonly analyzePdf: (path: string, signal?: AbortSignal) => Promise<PdfDocumentAnalysisV1> = analyzePdfDocument
  ) {}

  async preview(request: {
    workspaceRoot: string
    relativePath: string
    parsingMode?: DocumentParsingMode
    retryReasons?: DocumentQualityReasonV1[]
    unlimitedOcrServerUrl?: string
    idempotencyKey: string
  }): Promise<WorkspacePreviewResultV1> {
    const parseId = request.idempotencyKey.trim()
    if (!parseId) throw new DocumentEngineError('A preview id is required.', 'document_parse_failed')
    if (this.active.has(parseId)) {
      throw new DocumentEngineError('A preview with this id is already running.', 'document_parse_failed')
    }
    const controller = new AbortController()
    this.active.set(parseId, controller)
    try {
      return await this.previewWithSignal(request, controller.signal)
    } finally {
      this.active.delete(parseId)
    }
  }

  cancel(parseId: string): boolean {
    const controller = this.active.get(parseId)
    if (!controller) return false
    controller.abort(new DocumentEngineError('Document parsing was cancelled.', 'document_parse_cancelled'))
    return true
  }

  private async previewWithSignal(request: {
    workspaceRoot: string
    relativePath: string
    parsingMode?: DocumentParsingMode
    retryReasons?: DocumentQualityReasonV1[]
    unlimitedOcrServerUrl?: string
    idempotencyKey: string
  }, signal: AbortSignal): Promise<WorkspacePreviewResultV1> {
    throwIfPreviewCancelled(signal)
    const path = await resolveContainedPath({
      root: request.workspaceRoot,
      target: request.relativePath,
      mustExist: true,
      expect: 'file',
      rejectFinalLink: true
    })
    throwIfPreviewCancelled(signal)
    const info = await stat(path)
    if (info.size > MAX_PREVIEW_BYTES) throw Object.assign(new Error('File exceeds the 200 MiB preview limit.'), { code: 'resource_limit' })
    const extension = extname(path).toLowerCase()
    if (IMAGE_TYPES[extension]) {
      if (info.size > MAX_INLINE_BYTES) return metadata(path, info.size, IMAGE_TYPES[extension], 'Image is too large for an inline preview.')
      return {
        kind: 'image',
        mediaType: IMAGE_TYPES[extension],
        dataUrl: `data:${IMAGE_TYPES[extension]};base64,${(await readFile(path)).toString('base64')}`,
        sizeBytes: info.size
      }
    }
    if (extension === '.svg') {
      if (info.size > MAX_INLINE_BYTES) return metadata(path, info.size, 'image/svg+xml', 'SVG is too large for an inline preview.')
      return { kind: 'svg', sanitizedSvg: sanitizeSvg(await readFile(path, 'utf8')), sizeBytes: info.size }
    }
    if (extension === '.md' || extension === '.markdown' || extension === '.txt') {
      if (info.size > MAX_MARKDOWN_BYTES) return metadata(path, info.size, 'text/plain', 'Document is too large for rich Markdown preview.')
      const rawSource = await readFile(path, 'utf8')
      const source = extension === '.txt'
        ? rawSource
        : await inlineWorkspaceMarkdownImages(rawSource, request.workspaceRoot, path)
      const html = new MarkdownIt({ html: false, linkify: false, typographer: false }).render(source)
      return { kind: 'markdown', html, source, sizeBytes: info.size }
    }
    if (extension === '.pdf') {
      try {
        const analysis = await this.analyzePdf(path, signal)
        throwIfPreviewCancelled(signal)
        let document: Awaited<ReturnType<DocumentEngineService['parse']>> | undefined
        let documentError: { code: DocumentParseErrorCode; message: string } | undefined
        let effectiveMode: DocumentParsingMode = request.parsingMode ?? 'fast'
        let preferredEngine: 'unlimited-ocr-local' | 'mineru-local' | undefined
        if (!analysis.searchable && effectiveMode === 'auto') {
          if (request.unlimitedOcrServerUrl?.trim()) {
            effectiveMode = 'accurate'
            preferredEngine = 'unlimited-ocr-local'
          } else {
            const engines = await this.documents.listEngines?.().catch(() => []) ?? []
            if (engines.some((engine) => engine.id === 'mineru-local' && engine.state === 'available')) {
              effectiveMode = 'accurate'
              preferredEngine = 'mineru-local'
            }
          }
        }
        try {
          document = await this.documents.parse({
            parseId: request.idempotencyKey,
            workspaceRoot: request.workspaceRoot,
            relativePath: request.relativePath,
            mode: effectiveMode,
            ...(preferredEngine ? { preferredEngine } : {}),
            unlimitedOcrServerUrl: request.unlimitedOcrServerUrl,
            idempotencyKey: request.idempotencyKey,
            signal
          })
        } catch (error) {
          if (isDocumentCancellation(error) || signal.aborted) throw error
          documentError = previewDocumentError(error)
        }
        throwIfPreviewCancelled(signal)
        return {
          kind: 'pdf',
          relativePath: request.relativePath,
          pageCount: analysis.pageCount,
          searchable: analysis.searchable,
          pageTexts: analysis.pages,
          ...(info.size <= MAX_INLINE_BYTES
            ? { dataUrl: `data:application/pdf;base64,${(await readFile(path)).toString('base64')}` }
            : {}),
          truncated: analysis.truncated,
          warnings: [
            ...analysis.warnings,
            ...(document?.warnings ?? []),
            ...(documentError
              ? [`Document parsing failed (${documentError.code}): ${documentError.message} PDF.js reading and search remain available.`]
              : [])
          ],
          ...(request.retryReasons?.length ? { retryReasons: request.retryReasons } : {}),
          ...(documentError ? { documentError } : {}),
          ...(document ? {
            document: {
              engine: document.engine,
              engineVersion: document.engineVersion,
              quality: document.quality,
              route: mergeRetryReasons(document.route, request.retryReasons),
              headings: document.headings,
              references: document.references
            }
          } : {}),
          sizeBytes: info.size
        }
      } catch (error) {
        if (isDocumentCancellation(error) || signal.aborted) throw error
        const errorCode = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : ''
        if (errorCode === 'password_required' && info.size <= MAX_INLINE_BYTES) {
          return {
            kind: 'pdf',
            relativePath: request.relativePath,
            pageCount: 0,
            searchable: false,
            pageTexts: [],
            passwordProtected: true,
            dataUrl: `data:application/pdf;base64,${(await readFile(path)).toString('base64')}`,
            truncated: false,
            warnings: ['此 PDF 已加密，请输入密码解锁预览。'],
            sizeBytes: info.size
          }
        }
        return metadata(
          path,
          info.size,
          'application/pdf',
          error instanceof Error ? sanitizeDocumentDiagnostic(error.message) : 'The PDF could not be read.'
        )
      }
    }
    if (extension === '.docx' || extension === '.pptx' || extension === '.xlsx') {
      const structure = await officeStructure(path, extension)
      const parsed = await this.documents.parse({
        parseId: request.idempotencyKey,
        workspaceRoot: request.workspaceRoot,
        relativePath: request.relativePath,
        mode: request.parsingMode ?? 'fast',
        idempotencyKey: request.idempotencyKey,
        signal
      })
      const spreadsheetPreview = extension === '.xlsx'
        ? normalizeSpreadsheetPreviewMarkdown(parsed.markdown)
        : null
      const markdown = spreadsheetPreview?.markdown ?? (
        extension === '.docx'
          ? await inlineWorkspaceMarkdownImages(parsed.markdown, request.workspaceRoot, path)
          : parsed.markdown
      )
      return {
        kind: 'office',
        format: extension.slice(1) as 'docx' | 'pptx' | 'xlsx',
        markdown,
        ...(structure.pageCount !== undefined ? { pageCount: structure.pageCount } : {}),
        ...(structure.sheetNames ? { sheetNames: structure.sheetNames } : {}),
        warnings: [
          ...parsed.warnings,
          ...(spreadsheetPreview?.compacted
            ? ['已隐藏空单元格，并将稀疏工作表压缩为便于阅读的内容行。']
            : []),
          ...(spreadsheetPreview?.truncated
            ? [`预览最多显示 ${MAX_SPREADSHEET_PREVIEW_ROWS} 行；完整内容仍保留在原工作簿中。`]
            : [])
        ],
        sizeBytes: info.size
      }
    }
    return metadata(path, info.size, undefined, 'Preview is unavailable for this file type; open it in the system application.')
  }
}

const MAX_INLINE_MD_IMAGE_BYTES = 4 * 1024 * 1024
const MAX_INLINE_MD_TOTAL_BYTES = 12 * 1024 * 1024

async function inlineWorkspaceMarkdownImages(
  markdown: string,
  workspaceRoot: string,
  documentPath: string
): Promise<string> {
  const pattern = /!\[([^\]]*)\]\(([^)\r\n]+)\)/g
  const matches = [...markdown.matchAll(pattern)]
  if (matches.length === 0) return markdown

  const baseDir = dirname(documentPath)
  const replacements = new Map<string, string>()
  let totalBytes = 0

  for (const match of matches) {
    const rawTarget = (match[2] ?? '').trim()
    if (!rawTarget || replacements.has(rawTarget)) continue
    const stripped = rawTarget.replace(/^<|>$/g, '').split(/\s+["']/)[0]?.trim() ?? ''
    if (!stripped || /^(?:https?:|data:|blob:|mailto:|#)/i.test(stripped)) continue
    let decoded = stripped
    try { decoded = decodeURIComponent(stripped) } catch { /* keep raw */ }
    const ext = extname(decoded).toLowerCase()
    const mediaType = IMAGE_TYPES[ext]
    if (!mediaType) continue
    try {
      const candidateTarget = decoded.startsWith('/')
        ? posix.normalize(decoded.slice(1))
        : resolve(baseDir, decoded)
      const safePath = await resolveContainedPath({
        root: workspaceRoot,
        target: candidateTarget,
        mustExist: true,
        expect: 'file',
        rejectFinalLink: true
      })
      const fileInfo = await stat(safePath)
      if (fileInfo.size <= 0 || fileInfo.size > MAX_INLINE_MD_IMAGE_BYTES) continue
      if (totalBytes + fileInfo.size > MAX_INLINE_MD_TOTAL_BYTES) break
      const data = await readFile(safePath)
      totalBytes += data.byteLength
      replacements.set(rawTarget, `data:${mediaType};base64,${data.toString('base64')}`)
    } catch {
      // Uncontained or missing local image stays untouched and safely blocked by harden.
    }
  }

  if (replacements.size === 0) return markdown
  return markdown.replace(pattern, (full, alt: string, rawTarget: string) => {
    const key = rawTarget.trim()
    const inlined = replacements.get(key)
    return inlined ? `![${alt}](${inlined})` : full
  })
}

function mergeRetryReasons(
  route: DocumentParseResultV1['route'],
  retryReasons: DocumentQualityReasonV1[] | undefined
): DocumentParseResultV1['route'] {
  const switchReason = [...new Set([...(route.switchReason ?? []), ...(retryReasons ?? [])])]
  return switchReason.length > 0 ? { ...route, switchReason } : route
}

function throwIfPreviewCancelled(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new DocumentEngineError('Document parsing was cancelled.', 'document_parse_cancelled')
  }
}

function isDocumentCancellation(error: unknown): boolean {
  return error instanceof DocumentEngineError
    ? error.code === 'document_parse_cancelled'
    : typeof error === 'object' && error !== null && 'code' in error && error.code === 'document_parse_cancelled'
}

function previewDocumentError(error: unknown): { code: DocumentParseErrorCode; message: string } {
  const code = error instanceof DocumentEngineError
    ? error.code
    : 'document_parse_failed'
  const message = sanitizeDocumentDiagnostic(error instanceof Error ? error.message : String(error))
  return { code, message: message || 'Document parsing failed.' }
}

type SpreadsheetPreviewNormalization = {
  markdown: string
  compacted: boolean
  truncated: boolean
}

function splitMarkdownRow(line: string): string[] {
  const source = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  const cells: string[] = []
  let cell = ''
  let escaped = false
  for (const character of source) {
    if (escaped) {
      cell += character
      escaped = false
    } else if (character === '\\') {
      cell += character
      escaped = true
    } else if (character === '|') {
      cells.push(cell.trim())
      cell = ''
    } else {
      cell += character
    }
  }
  cells.push(cell.trim())
  return cells
}

function isMarkdownSeparator(cells: string[]): boolean {
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell))
}

function isEmptySpreadsheetCell(cell: string, header: boolean): boolean {
  const normalized = cell.trim()
  return !normalized || /^nan$/i.test(normalized) || (header && /^unnamed:\s*\d+$/i.test(normalized))
}

function escapeMarkdownCell(cell: string): string {
  return cell.replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>')
}

function normalizeTableBlock(lines: string[]): SpreadsheetPreviewNormalization {
  const rows = lines.map(splitMarkdownRow)
  const contentRows = rows.filter((cells) => !isMarkdownSeparator(cells))
  const width = Math.max(0, ...contentRows.map((cells) => cells.length))
  const totalCells = Math.max(1, contentRows.length * Math.max(1, width))
  const emptyCells = contentRows.reduce(
    (sum, cells, rowIndex) => sum + Array.from({ length: width }, (_, index) =>
      isEmptySpreadsheetCell(cells[index] ?? '', rowIndex === 0) ? 1 : 0
    ).reduce<number>((rowSum, value) => rowSum + value, 0),
    0
  )
  const compacted = width > 12 || emptyCells / totalCells > 0.45

  if (!compacted) {
    const cleaned = rows.map((cells, rowIndex) => {
      if (isMarkdownSeparator(cells)) return `| ${cells.join(' | ')} |`
      return `| ${cells.map((cell) => isEmptySpreadsheetCell(cell, rowIndex === 0) ? '' : cell).join(' | ')} |`
    })
    return { markdown: cleaned.join('\n'), compacted: false, truncated: false }
  }

  const meaningful = contentRows
    .map((cells, rowIndex) => cells.filter((cell) => !isEmptySpreadsheetCell(cell, rowIndex === 0)))
    .filter((cells) => cells.length > 0)
  const truncated = meaningful.length > MAX_SPREADSHEET_PREVIEW_ROWS
  const visible = meaningful.slice(0, MAX_SPREADSHEET_PREVIEW_ROWS)
  return {
    markdown: [
      '| 行 | 内容 |',
      '| --- | --- |',
      ...visible.map((cells, index) =>
        `| ${index + 1} | ${escapeMarkdownCell(cells.join(' · '))} |`
      )
    ].join('\n'),
    compacted: true,
    truncated
  }
}

export function normalizeSpreadsheetPreviewMarkdown(markdown: string): SpreadsheetPreviewNormalization {
  const lines = markdown.split(/\r?\n/)
  const output: string[] = []
  let compacted = false
  let truncated = false

  for (let index = 0; index < lines.length;) {
    if (!/^\s*\|.*\|\s*$/.test(lines[index])) {
      output.push(lines[index])
      index += 1
      continue
    }
    const block: string[] = []
    while (index < lines.length && /^\s*\|.*\|\s*$/.test(lines[index])) {
      block.push(lines[index])
      index += 1
    }
    const normalized = normalizeTableBlock(block)
    output.push(normalized.markdown)
    compacted ||= normalized.compacted
    truncated ||= normalized.truncated
  }

  return { markdown: output.join('\n'), compacted, truncated }
}

function metadata(path: string, sizeBytes: number, mediaType: string | undefined, message: string): WorkspacePreviewResultV1 {
  return { kind: 'metadata', name: path.split(/[\\/]/).pop() || path, ...(mediaType ? { mediaType } : {}), sizeBytes, message }
}

export function sanitizeSvg(source: string): string {
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw Object.assign(new Error('SVG entities and doctypes are not allowed.'), { code: 'unsafe_file' })
  return source
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<foreignObject\b[^>]*>[\s\S]*?<\/foreignObject\s*>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s+(?:href|xlink:href)\s*=\s*(["'])\s*(?:https?:|file:|javascript:|data:text\/html)[\s\S]*?\1/gi, '')
}

async function officeStructure(path: string, extension: string): Promise<{ pageCount?: number; sheetNames?: string[] }> {
  const contents = await readFile(path)
  inspectOfficeArchive(contents)
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(contents, { createFolders: false })
  } catch {
    throw Object.assign(new Error('Office file is not a valid OOXML archive.'), { code: 'invalid_document' })
  }
  const names = Object.keys(zip.files)
  if (extension === '.pptx') {
    if (!zip.file('[Content_Types].xml') || !zip.file('ppt/presentation.xml')) throw new Error('PPTX is missing required presentation parts.')
    const slides = names.filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    if (slides.length === 0) throw new Error('PPTX contains no slides.')
    return { pageCount: slides.length }
  }
  if (extension === '.docx') {
    const document = zip.file('word/document.xml')
    if (!zip.file('[Content_Types].xml') || !document) throw new Error('DOCX is missing required document parts.')
    const xml = await document.async('string')
    if (!/<w:body[\s>]/.test(xml)) throw new Error('DOCX has no valid document body.')
    return {}
  }
  const workbook = zip.file('xl/workbook.xml')
  if (!zip.file('[Content_Types].xml') || !workbook) throw new Error('XLSX is missing required workbook parts.')
  const xml = await workbook.async('string')
  const sheetNames = [...xml.matchAll(/<sheet\b[^>]*\bname=(?:"([^"]*)"|'([^']*)')/g)]
    .map((match) => decodeXml(match[1] ?? match[2] ?? ''))
    .slice(0, 256)
  if (sheetNames.length === 0) throw new Error('XLSX contains no worksheets.')
  return { sheetNames }
}

function decodeXml(value: string): string {
  return value.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
}
