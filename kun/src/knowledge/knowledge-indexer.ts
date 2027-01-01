import { createHash } from 'node:crypto'
import { basename, extname } from 'node:path'
import type {
  LocalKnowledgeDocV1,
  LocalKnowledgeFormatV1,
  LocalKnowledgeLayerV1,
  StandardAuthorityTierV1
} from '../contracts/knowledge-library.js'
import { inferStandardAuthority } from './authority-resolver.js'
import type { LocalKnowledgeStore, UpsertLocalChunkInput } from './knowledge-store.js'

const DEFAULT_CHUNK_MAX_CHARS = 800
const DEFAULT_CHUNK_OVERLAP_CHARS = 120

export interface ChunkingOptions {
  maxChars?: number
  overlapChars?: number
}

export interface PdfPageInput {
  page: number
  text: string
}

function splitTextWithOverlap(text: string, maxChars: number, overlapChars: number): Array<{ text: string; offset: number }> {
  const cleaned = text.replace(/\r\n/g, '\n').trim()
  if (!cleaned) return []
  if (cleaned.length <= maxChars) return [{ text: cleaned, offset: 0 }]

  const segments: Array<{ text: string; offset: number }> = []
  let start = 0
  while (start < cleaned.length) {
    const rawEnd = Math.min(cleaned.length, start + maxChars)
    let end = rawEnd
    if (rawEnd < cleaned.length) {
      // Prefer splitting on paragraph break, newline, or Chinese/English sentence end
      const windowStart = Math.max(start + Math.floor(maxChars * 0.55), start + 1)
      const slice = cleaned.slice(windowStart, rawEnd)
      const breakOffsets = [
        slice.lastIndexOf('\n\n'),
        slice.lastIndexOf('\n'),
        slice.lastIndexOf('。'),
        slice.lastIndexOf('；'),
        slice.lastIndexOf('. '),
        slice.lastIndexOf('; ')
      ]
      const best = Math.max(...breakOffsets)
      if (best > 0) {
        end = windowStart + best + 1
      }
    }
    const piece = cleaned.slice(start, end).trim()
    if (piece) {
      segments.push({ text: piece, offset: start })
    }
    if (end >= cleaned.length) break
    const nextStart = Math.max(start + 1, end - overlapChars)
    start = nextStart
  }
  return segments
}

export function chunkPdfPages(
  pages: readonly PdfPageInput[],
  options: ChunkingOptions = {}
): UpsertLocalChunkInput[] {
  const maxChars = options.maxChars ?? DEFAULT_CHUNK_MAX_CHARS
  const overlapChars = options.overlapChars ?? DEFAULT_CHUNK_OVERLAP_CHARS
  const chunks: UpsertLocalChunkInput[] = []
  let chunkIndex = 0

  for (const page of pages) {
    const text = page.text.trim()
    if (!text) {
      // Keep a minimal placeholder so scanned/diagram pages remain addressable by page number
      chunks.push({
        chunkIndex: chunkIndex++,
        pageNumber: page.page,
        headingPath: [`第 ${page.page} 页`],
        content: `[第 ${page.page} 页为扫描图像或无文本层，可点击原页视图查看原图]`,
        charOffset: 0
      })
      continue
    }

    const segments = splitTextWithOverlap(text, maxChars, overlapChars)
    for (const seg of segments) {
      chunks.push({
        chunkIndex: chunkIndex++,
        pageNumber: page.page,
        headingPath: [`第 ${page.page} 页`],
        content: seg.text,
        charOffset: seg.offset
      })
    }
  }
  return chunks
}

export function chunkMarkdownDocument(
  markdown: string,
  options: ChunkingOptions = {}
): UpsertLocalChunkInput[] {
  const maxChars = options.maxChars ?? DEFAULT_CHUNK_MAX_CHARS
  const overlapChars = options.overlapChars ?? DEFAULT_CHUNK_OVERLAP_CHARS
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')

  const sections: Array<{ headingPath: string[]; body: string; offset: number }> = []
  const headingStack: Array<{ level: number; text: string }> = []
  let currentLines: string[] = []
  let sectionOffset = 0
  let runningOffset = 0

  const flush = (): void => {
    const body = currentLines.join('\n').trim()
    if (body) {
      sections.push({
        headingPath: headingStack.map((h) => h.text),
        body,
        offset: sectionOffset
      })
    }
    currentLines = []
  }

  for (const line of lines) {
    const headingMatch = line.match(/^(#{1,4})\s+(.+?)\s*#*$/)
    if (headingMatch) {
      flush()
      const level = headingMatch[1].length
      const title = headingMatch[2].trim()
      while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= level) {
        headingStack.pop()
      }
      headingStack.push({ level, text: title })
      sectionOffset = runningOffset
      currentLines.push(line)
    } else {
      if (currentLines.length === 0) sectionOffset = runningOffset
      currentLines.push(line)
    }
    runningOffset += line.length + 1
  }
  flush()

  const chunks: UpsertLocalChunkInput[] = []
  let chunkIndex = 0
  for (const sec of sections) {
    const segments = splitTextWithOverlap(sec.body, maxChars, overlapChars)
    for (const seg of segments) {
      chunks.push({
        chunkIndex: chunkIndex++,
        headingPath: sec.headingPath,
        content: seg.text,
        charOffset: sec.offset + seg.offset
      })
    }
  }
  return chunks
}

export function chunkPlainTextDocument(
  text: string,
  options: ChunkingOptions = {}
): UpsertLocalChunkInput[] {
  const maxChars = options.maxChars ?? DEFAULT_CHUNK_MAX_CHARS
  const overlapChars = options.overlapChars ?? DEFAULT_CHUNK_OVERLAP_CHARS
  const segments = splitTextWithOverlap(text, maxChars, overlapChars)
  return segments.map((seg, idx) => ({
    chunkIndex: idx,
    headingPath: [],
    content: seg.text,
    charOffset: seg.offset
  }))
}

export function sha256Buffer(bytes: Buffer | Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export function detectLocalKnowledgeFormat(filePath: string): LocalKnowledgeFormatV1 | null {
  const ext = extname(filePath).toLowerCase()
  if (ext === '.pdf') return 'pdf'
  if (ext === '.md' || ext === '.markdown') return 'md'
  if (ext === '.txt') return 'txt'
  if (ext === '.docx') return 'docx'
  return null
}

export function deriveLocalDocMetadata(input: {
  fileName: string
  sampleText: string
  explicitTitle?: string
  explicitAuthorityTier?: StandardAuthorityTierV1
  explicitStandardCode?: string
  explicitRegionTag?: string
}): {
  title: string
  authorityTier: StandardAuthorityTierV1
  standardCode?: string
  regionTag?: string
} {
  const baseName = basename(input.fileName, extname(input.fileName)).trim()
  const inferred = inferStandardAuthority(`${baseName}\n${input.sampleText.slice(0, 3000)}`)

  let title = input.explicitTitle?.trim() || ''
  if (!title) {
    // Prefer a Markdown H1 if present in sampleText
    const h1 = input.sampleText.match(/^#\s+([^\n]{2,120})/m)
    title = h1 ? h1[1].trim() : baseName || '未命名资料'
  }

  return {
    title,
    authorityTier: input.explicitAuthorityTier ?? inferred.authorityTier,
    standardCode: input.explicitStandardCode?.trim() || inferred.standardCode,
    regionTag: input.explicitRegionTag?.trim() || inferred.regionTag
  }
}

export interface IndexLocalDocumentInput {
  sourcePath: string
  fileSize: number
  sha256: string
  format: LocalKnowledgeFormatV1
  layer: LocalKnowledgeLayerV1
  projectId?: string
  packId?: string
  title?: string
  authorityTier?: StandardAuthorityTierV1
  standardCode?: string
  regionTag?: string
  pdfPages?: readonly PdfPageInput[]
  pageCount?: number
  textContent?: string
  warnings?: string[]
  nowIso?: string
}

export function prepareLocalDocumentForStore(
  input: IndexLocalDocumentInput
): {
  doc: import('./knowledge-store.js').UpsertLocalDocInput
  chunks: UpsertLocalChunkInput[]
} {
  let chunks: UpsertLocalChunkInput[]
  let sampleText = ''
  let pageCount = input.pageCount ?? 0

  if (input.format === 'pdf') {
    const pages = input.pdfPages ?? []
    pageCount = Math.max(pageCount, pages.length)
    chunks = chunkPdfPages(pages)
    sampleText = pages
      .slice(0, 3)
      .map((p) => p.text)
      .join('\n')
  } else if (input.format === 'md') {
    const text = input.textContent ?? ''
    chunks = chunkMarkdownDocument(text)
    sampleText = text.slice(0, 3000)
    pageCount = Math.max(1, pageCount)
  } else {
    const text = input.textContent ?? ''
    chunks = chunkPlainTextDocument(text)
    sampleText = text.slice(0, 3000)
    pageCount = Math.max(1, pageCount)
  }

  const meta = deriveLocalDocMetadata({
    fileName: basename(input.sourcePath),
    sampleText,
    explicitTitle: input.title,
    explicitAuthorityTier: input.authorityTier,
    explicitStandardCode: input.standardCode,
    explicitRegionTag: input.regionTag
  })

  return {
    doc: {
      sha256: input.sha256,
      layer: input.layer,
      projectId: input.projectId,
      packId: input.packId,
      title: meta.title,
      sourcePath: input.sourcePath,
      format: input.format,
      authorityTier: meta.authorityTier,
      standardCode: meta.standardCode,
      regionTag: meta.regionTag,
      pageCount,
      fileSize: input.fileSize,
      warnings: input.warnings ?? [],
      nowIso: input.nowIso
    },
    chunks
  }
}

export function indexLocalDocumentIntoStore(
  store: LocalKnowledgeStore,
  input: IndexLocalDocumentInput
): { doc: LocalKnowledgeDocV1; deduplicated: boolean } {
  const prepared = prepareLocalDocumentForStore(input)
  return store.upsertDocument(prepared.doc, prepared.chunks)
}
