import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import { isWriteTextFileExtension } from '../../shared/write-text-file'
import { canonicalizeContainmentRoot, resolveContainedPath } from './canonical-containment'
import { expandHomePath } from './workspace-paths'

export const WRITE_DOCUMENT_INDEX_LIMITS = {
  maxFiles: 20_000,
  maxFileBytes: 2_000_000,
  maxTotalBytes: 64 * 1024 * 1024,
  maxEntries: 200_000
} as const
const MANIFEST_CACHE_MS = 1_000
const MAX_CACHED_WORKSPACES = 4
const MAX_BINARY_HASH_BYTES = 64 * 1024 * 1024
const PARSED_SOURCE_EXTENSIONS = new Set(['.pdf', '.docx', '.xlsx', '.pptx'])
const PARSED_CACHE_TEXT_EXTENSIONS = new Set(['.md', '.markdown', '.mdx', '.txt', '.text', '.csv'])
const CACHE_MANIFEST_NAMES = new Set(['workwise-result.json', 'result.json', 'metadata.json', 'source.json'])
const GENERIC_CACHE_STEMS = new Set(['document', 'content', 'output', 'parsed', 'index', 'text', 'summary', 'result', 'metadata', 'source'])
const SKIP_DIRECTORIES = new Set([
  '.git', '.hg', '.svn', 'node_modules', 'dist', 'out', 'build', '.workwise', '.next',
  'coverage', '.cache', '.idea', '.pnpm-store', '.turbo', '.venv', '.vscode', '.yarn',
  '.yarn-cache', '.parcel-cache', 'log', 'logs', 'target', 'temp', 'tmp', 'vendor', 'venv'
])

export type WriteIndexedDocumentSourceKind = 'workspace-text' | 'parsed-document-cache'

export type WriteIndexedDocument = {
  path: string
  relativePath: string
  content: string
  size: number
  modifiedAt: number
  markdown: boolean
  sourceKind?: WriteIndexedDocumentSourceKind
  sourceRelativePath?: string
  displayLabel?: string
}
export type WriteDocumentIndex = {
  workspaceRoot: string
  builtAt: number
  documents: WriteIndexedDocument[]
  skippedFiles: number
  truncated: boolean
  limits: typeof WRITE_DOCUMENT_INDEX_LIMITS
}
type CachedFile = { size: number; modifiedAt: number; changedAt: number; inode: number; document: WriteIndexedDocument }
type CachedBinaryHash = { size: number; modifiedAt: number; changedAt: number; inode: number; sha256: string }
type WorkspaceCache = {
  index: WriteDocumentIndex
  files: Map<string, CachedFile>
  binaryHashes: Map<string, CachedBinaryHash>
}
const caches = new Map<string, WorkspaceCache>()
const inFlight = new Map<string, Promise<WriteDocumentIndex>>()
let invalidationEpoch = 0

/** Call after internal mutations; external edits are discovered during manifest refresh. */
export function invalidateWriteDocumentIndex(workspaceRoot?: string, changedPath?: string): void {
  invalidationEpoch += 1
  if (!workspaceRoot) { caches.clear(); inFlight.clear(); return }
  if (changedPath) {
    for (const entry of caches.values()) {
      entry.files.delete(changedPath)
      entry.binaryHashes.delete(changedPath)
      entry.index = { ...entry.index, builtAt: 0 }
    }
    inFlight.clear()
    return
  }
  // The caller may use a lexical alias for the canonical root. Clearing all four
  // bounded caches avoids retaining stale source under an equivalent alias.
  caches.clear()
  inFlight.clear()
}

type ReadStableTextResult =
  | { status: 'ok'; bytes: Buffer; size: number; modifiedAt: number; changedAt: number; inode: number }
  | { status: 'skip'; truncated: boolean }

async function readStableTextFile(safePath: string): Promise<ReadStableTextResult> {
  const handle = await open(safePath, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const current = await handle.stat()
    if (!current.isFile() || current.size > WRITE_DOCUMENT_INDEX_LIMITS.maxFileBytes) {
      return { status: 'skip', truncated: true }
    }
    const bytes = await handle.readFile()
    const after = await handle.stat()
    // A changing file cannot become a stable cached authority snapshot.
    if (
      bytes.length > WRITE_DOCUMENT_INDEX_LIMITS.maxFileBytes ||
      bytes.includes(0) ||
      after.size !== current.size ||
      after.mtimeMs !== current.mtimeMs ||
      after.ctimeMs !== current.ctimeMs
    ) {
      return { status: 'skip', truncated: true }
    }
    return { status: 'ok', bytes, size: after.size, modifiedAt: after.mtimeMs, changedAt: after.ctimeMs, inode: after.ino }
  } finally {
    await handle.close()
  }
}

type WorkspaceBinaryCandidate = {
  path: string
  relativePath: string
  basenameLower: string
  stemLower: string
}

async function computeBinarySha256(
  safePath: string,
  previous?: WorkspaceCache,
  nextHashes?: Map<string, CachedBinaryHash>
): Promise<string | null> {
  try {
    const info = await lstat(safePath)
    if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_BINARY_HASH_BYTES) return null
    const cached = previous?.binaryHashes.get(safePath)
    if (cached && cached.size === info.size && cached.modifiedAt === info.mtimeMs && cached.changedAt === info.ctimeMs && cached.inode === info.ino) {
      nextHashes?.set(safePath, cached)
      return cached.sha256
    }
    const handle = await open(safePath, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const current = await handle.stat()
      if (!current.isFile() || current.size > MAX_BINARY_HASH_BYTES) return null
      const bytes = await handle.readFile()
      const after = await handle.stat()
      if (after.size !== current.size || after.mtimeMs !== current.mtimeMs || after.ctimeMs !== current.ctimeMs) return null
      const sha256 = createHash('sha256').update(bytes).digest('hex')
      nextHashes?.set(safePath, { size: after.size, modifiedAt: after.mtimeMs, changedAt: after.ctimeMs, inode: after.ino, sha256 })
      return sha256
    } finally {
      await handle.close()
    }
  } catch {
    return null
  }
}

function normalizeSourceLabel(raw: string | undefined, root: string): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim().replaceAll('\\', '/')
  if (!trimmed) return undefined
  if (isAbsolute(trimmed)) {
    const rel = relative(root, resolve(trimmed)).replaceAll('\\', '/')
    if (rel && !rel.startsWith('..') && !isAbsolute(rel)) return rel
    return basename(trimmed)
  }
  const stripped = trimmed.replace(/^\.\/+/, '')
  if (!stripped || stripped.startsWith('..') || stripped.includes('/../')) return basename(stripped) || undefined
  return stripped
}

type CacheManifestInfo = {
  markdownPath?: string
  sourceRelativePath?: string
  sourceSha256?: string
  title?: string
  inlineSummaryText?: string
}

function extractStringField(obj: Record<string, unknown> | undefined, keys: readonly string[]): string | undefined {
  if (!obj) return undefined
  for (const key of keys) {
    const value = obj[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return undefined
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

function extractJsonSummaryText(parsed: unknown): string {
  const rootObj = asRecord(parsed)
  if (!rootObj) return ''
  const resultObj = asRecord(rootObj.result)
  const parts: string[] = []
  const pushLine = (value: unknown) => {
    if (typeof value === 'string' && value.trim()) parts.push(value.trim())
  }

  for (const container of [rootObj, resultObj]) {
    if (!container) continue
    const title = extractStringField(container, ['title', 'documentTitle', 'name', 'sourceFileName', 'originalFileName'])
    if (title) parts.push(`# ${title}`)
    pushLine(container.summary)
    pushLine(container.description)
    pushLine(container.abstract)
    pushLine(container.excerpt)
    pushLine(container.text)
    pushLine(container.content)
    pushLine(container.markdown)

    if (Array.isArray(container.headings)) {
      for (const heading of container.headings.slice(0, 200)) {
        const h = asRecord(heading)
        if (typeof heading === 'string' && heading.trim()) parts.push(`## ${heading.trim()}`)
        else if (h && typeof h.text === 'string' && h.text.trim()) parts.push(`## ${h.text.trim()}`)
      }
    }
    if (Array.isArray(container.tables)) {
      for (const table of container.tables.slice(0, 100)) {
        const t = asRecord(table)
        if (typeof table === 'string' && table.trim()) parts.push(table.trim())
        else if (t && typeof t.markdown === 'string' && t.markdown.trim()) parts.push(t.markdown.trim())
      }
    }
    if (Array.isArray(container.sections)) {
      for (const section of container.sections.slice(0, 200)) {
        const s = asRecord(section)
        if (!s) continue
        if (typeof s.title === 'string' && s.title.trim()) parts.push(`## ${s.title.trim()}`)
        pushLine(s.summary ?? s.text ?? s.content ?? s.markdown)
      }
    }
    if (Array.isArray(container.pages)) {
      for (const page of container.pages.slice(0, 200)) {
        const p = asRecord(page)
        if (p) pushLine(p.text ?? p.summary ?? p.content)
      }
    }
    if (Array.isArray(container.sheets)) {
      for (const sheet of container.sheets.slice(0, 100)) {
        const s = asRecord(sheet)
        if (!s) continue
        if (typeof s.name === 'string' && s.name.trim()) parts.push(`## ${s.name.trim()}`)
        pushLine(s.summary ?? s.text ?? s.markdown)
      }
    }
  }

  return [...new Set(parts)].join('\n\n').trim()
}

function parseCacheManifest(raw: string, root: string): CacheManifestInfo | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  const obj = asRecord(parsed)
  if (!obj) return null
  const resultObj = asRecord(obj.result)
  const sourceObj = asRecord(obj.source)
  const metadataObj = asRecord(obj.metadata)

  const sourceFieldKeys = [
    'sourceRelativePath', 'originalRelativePath', 'relativePath',
    'sourcePath', 'originalPath', 'sourceFileName', 'originalFileName',
    'sourceName', 'fileName', 'filename'
  ] as const

  const rawSource =
    extractStringField(obj, sourceFieldKeys) ??
    extractStringField(resultObj, sourceFieldKeys) ??
    extractStringField(sourceObj, sourceFieldKeys) ??
    extractStringField(metadataObj, sourceFieldKeys)

  const markdownPath =
    extractStringField(obj, ['markdownPath', 'textPath', 'parsedPath']) ??
    extractStringField(resultObj, ['markdownPath', 'textPath', 'parsedPath'])

  const sourceSha256 =
    extractStringField(obj, ['sourceSha256', 'sha256']) ??
    extractStringField(resultObj, ['sourceSha256', 'sha256']) ??
    extractStringField(sourceObj, ['sha256'])

  let title = extractStringField(obj, ['title', 'documentTitle']) ?? extractStringField(resultObj, ['title', 'documentTitle'])
  if (!title && Array.isArray(resultObj?.headings)) {
    const firstHeading = asRecord(resultObj.headings[0])
    if (typeof firstHeading?.text === 'string' && firstHeading.text.trim()) title = firstHeading.text.trim()
  }

  const inlineSummaryText = extractJsonSummaryText(parsed)

  return {
    markdownPath,
    sourceRelativePath: normalizeSourceLabel(rawSource, root),
    sourceSha256,
    title,
    ...(inlineSummaryText ? { inlineSummaryText } : {})
  }
}

function inferSourceFromFileName(
  fileName: string,
  binaryCandidates: readonly WorkspaceBinaryCandidate[]
): string | undefined {
  // Handle compound cached filenames like `TB_10601-2022.pdf.md`, `report.docx.txt`, `sheet.xlsx.csv`, `spec.pdf.json`
  const compoundMatch = fileName.match(/^(.+\.(?:pdf|docx|xlsx|pptx))\.(?:md|markdown|mdx|txt|text|csv|json)$/i)
  if (compoundMatch) {
    const originalName = compoundMatch[1]!
    const lower = originalName.toLowerCase()
    const exactWorkspace = binaryCandidates.filter((c) => c.basenameLower === lower)
    if (exactWorkspace.length === 1) return exactWorkspace[0]!.relativePath
    return originalName
  }
  const stem = basename(fileName, extname(fileName))
  const stemLower = stem.toLowerCase()
  if (!stemLower || GENERIC_CACHE_STEMS.has(stemLower)) return undefined
  const stemMatches = binaryCandidates.filter((c) => c.stemLower === stemLower)
  if (stemMatches.length === 1) return stemMatches[0]!.relativePath
  return undefined
}

async function resolveContainedRealDir(root: string, target: string): Promise<string | null> {
  try {
    const info = await lstat(target)
    if (!info.isDirectory() || info.isSymbolicLink()) return null
    const safe = await resolveContainedPath({ root, target, mustExist: true, expect: 'directory', rejectFinalLink: true })
    return safe === target ? safe : null
  } catch {
    return null
  }
}

async function buildIndex(root: string, previous?: WorkspaceCache): Promise<WorkspaceCache> {
  const documents: WriteIndexedDocument[] = []
  const files = new Map<string, CachedFile>()
  const binaryHashes = new Map<string, CachedBinaryHash>()
  const binaryCandidates: WorkspaceBinaryCandidate[] = []
  const stack = [root]
  let skippedFiles = 0
  let truncated = false
  let totalBytes = 0
  let examined = 0
  let scannedEntries = 0

  while (stack.length) {
    const directory = stack.pop()!
    let entries
    try {
      if ((await lstat(directory)).isSymbolicLink()) { skippedFiles++; continue }
      const safeDirectory = await resolveContainedPath({ root, target: directory, allowRoot: true, mustExist: true, expect: 'directory', rejectFinalLink: true })
      // Root is already canonical; a different result means an intermediate
      // directory was replaced with a link, even if its target is inside root.
      if (safeDirectory !== directory) { skippedFiles++; continue }
      entries = await readdir(directory, { withFileTypes: true })
    } catch { skippedFiles++; continue }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (++scannedEntries > WRITE_DOCUMENT_INDEX_LIMITS.maxEntries) { truncated = true; break }
      const path = join(directory, entry.name)
      if (entry.isSymbolicLink()) { skippedFiles++; continue }
      if (entry.isDirectory()) {
        if (!SKIP_DIRECTORIES.has(entry.name)) stack.push(path)
        continue
      }
      if (!entry.isFile()) continue
      const ext = extname(entry.name).toLowerCase()
      if (PARSED_SOURCE_EXTENSIONS.has(ext)) {
        const relPath = relative(root, path).replaceAll('\\', '/')
        binaryCandidates.push({
          path,
          relativePath: relPath,
          basenameLower: entry.name.toLowerCase(),
          stemLower: basename(entry.name, extname(entry.name)).toLowerCase()
        })
        continue
      }
      if (!isWriteTextFileExtension(ext)) continue
      if (documents.length >= WRITE_DOCUMENT_INDEX_LIMITS.maxFiles) { truncated = true; break }
      if (++examined % 32 === 0) await yieldToEventLoop()
      try {
        const safe = await resolveContainedPath({ root, target: path, mustExist: true, expect: 'file', rejectFinalLink: true })
        if (safe !== path) { skippedFiles++; continue }
        const info = await lstat(path)
        if (!info.isFile() || info.isSymbolicLink()) { skippedFiles++; continue }
        if (info.size > WRITE_DOCUMENT_INDEX_LIMITS.maxFileBytes || totalBytes + info.size > WRITE_DOCUMENT_INDEX_LIMITS.maxTotalBytes) {
          skippedFiles++; truncated = true; continue
        }
        const cached = previous?.files.get(safe)
        let record: CachedFile
        if (cached && cached.size === info.size && cached.modifiedAt === info.mtimeMs && cached.changedAt === info.ctimeMs && cached.inode === info.ino) record = cached
        else {
          const read = await readStableTextFile(safe)
          if (read.status === 'skip') { skippedFiles++; if (read.truncated) truncated = true; continue }
          const document: WriteIndexedDocument = {
            path: safe,
            relativePath: relative(root, safe).replaceAll('\\', '/'),
            content: read.bytes.toString('utf8'),
            size: read.bytes.length,
            modifiedAt: read.modifiedAt,
            markdown: /\.(md|markdown|mdx)$/i.test(safe),
            sourceKind: 'workspace-text'
          }
          record = { size: read.size, modifiedAt: read.modifiedAt, changedAt: read.changedAt, inode: read.inode, document }
        }
        if (totalBytes + record.document.size > WRITE_DOCUMENT_INDEX_LIMITS.maxTotalBytes) { skippedFiles++; truncated = true; continue }
        totalBytes += record.document.size
        files.set(safe, record)
        documents.push(record.document)
      } catch { skippedFiles++ }
    }
    if (scannedEntries > WRITE_DOCUMENT_INDEX_LIMITS.maxEntries) break
    if (documents.length >= WRITE_DOCUMENT_INDEX_LIMITS.maxFiles) { if (stack.length) truncated = true; break }
  }

  // Also index parsed PDF/DOCX/XLSX/PPTX cache artifacts under `<root>/.workwise/cache/documents/`,
  // while continuing to skip every other internal directory inside `.workwise/`.
  const workwiseDir = await resolveContainedRealDir(root, join(root, '.workwise'))
  const cacheDir = workwiseDir ? await resolveContainedRealDir(root, join(workwiseDir, 'cache')) : null
  const parsedCacheRoot = cacheDir ? await resolveContainedRealDir(root, join(cacheDir, 'documents')) : null

  if (parsedCacheRoot && !truncated) {
    let shaToBinaryRel: Map<string, string> | null = null
    const resolveBinaryBySha256 = async (sha256: string | undefined): Promise<string | undefined> => {
      if (!sha256 || binaryCandidates.length === 0) return undefined
      if (!shaToBinaryRel) {
        shaToBinaryRel = new Map()
        for (const candidate of binaryCandidates) {
          const safeBin = await resolveContainedPath({
            root,
            target: candidate.path,
            mustExist: true,
            expect: 'file',
            rejectFinalLink: true
          }).catch(() => null)
          if (!safeBin || safeBin !== candidate.path) continue
          const digest = await computeBinarySha256(safeBin, previous, binaryHashes)
          if (digest && !shaToBinaryRel.has(digest)) shaToBinaryRel.set(digest, candidate.relativePath)
        }
      }
      return shaToBinaryRel.get(sha256)
    }

    const indexedCachePaths = new Set<string>()
    const handledAttemptsDirs = new Set<string>()
    const manifestByDir = new Map<string, CacheManifestInfo>()

    const addParsedCacheDocument = async (
      safeFilePath: string,
      options: { sourceRelativePath?: string; displayLabel?: string; overrideContent?: string }
    ): Promise<boolean> => {
      if (indexedCachePaths.has(safeFilePath)) return false
      if (documents.length >= WRITE_DOCUMENT_INDEX_LIMITS.maxFiles) { truncated = true; return false }
      if (++examined % 32 === 0) await yieldToEventLoop()
      try {
        const info = await lstat(safeFilePath)
        if (!info.isFile() || info.isSymbolicLink()) { skippedFiles++; return false }
        if (info.size > WRITE_DOCUMENT_INDEX_LIMITS.maxFileBytes || totalBytes + info.size > WRITE_DOCUMENT_INDEX_LIMITS.maxTotalBytes) {
          skippedFiles++; truncated = true; return false
        }
        const relPath = relative(root, safeFilePath).replaceAll('\\', '/')
        const displayLabel = options.displayLabel || options.sourceRelativePath || relative(parsedCacheRoot, safeFilePath).replaceAll('\\', '/')

        const cached = previous?.files.get(safeFilePath)
        let record: CachedFile
        if (
          options.overrideContent === undefined &&
          cached &&
          cached.size === info.size &&
          cached.modifiedAt === info.mtimeMs &&
          cached.changedAt === info.ctimeMs &&
          cached.inode === info.ino &&
          cached.document.sourceRelativePath === options.sourceRelativePath &&
          cached.document.displayLabel === displayLabel
        ) {
          record = cached
        } else {
          let content: string
          let size: number
          let modifiedAt = info.mtimeMs
          let changedAt = info.ctimeMs
          let inode = info.ino
          if (options.overrideContent !== undefined) {
            content = options.overrideContent
            size = Buffer.byteLength(content, 'utf8')
            if (size > WRITE_DOCUMENT_INDEX_LIMITS.maxFileBytes) { skippedFiles++; truncated = true; return false }
          } else {
            const read = await readStableTextFile(safeFilePath)
            if (read.status === 'skip') { skippedFiles++; if (read.truncated) truncated = true; return false }
            content = read.bytes.toString('utf8')
            size = read.bytes.length
            modifiedAt = read.modifiedAt
            changedAt = read.changedAt
            inode = read.inode
          }
          const document: WriteIndexedDocument = {
            path: safeFilePath,
            relativePath: relPath,
            content,
            size,
            modifiedAt,
            // Parsed cache artifacts feed BM25 retrieval without polluting visible
            // user Markdown wiki-link graphs in write-document-service.
            markdown: false,
            sourceKind: 'parsed-document-cache',
            ...(options.sourceRelativePath ? { sourceRelativePath: options.sourceRelativePath } : {}),
            displayLabel
          }
          record = { size: info.size, modifiedAt, changedAt, inode, document }
        }
        if (totalBytes + record.document.size > WRITE_DOCUMENT_INDEX_LIMITS.maxTotalBytes) { skippedFiles++; truncated = true; return false }
        totalBytes += record.document.size
        files.set(safeFilePath, record)
        documents.push(record.document)
        indexedCachePaths.add(safeFilePath)
        return true
      } catch {
        skippedFiles++
        return false
      }
    }

    const cacheStack: string[] = [parsedCacheRoot]
    while (cacheStack.length) {
      const dir = cacheStack.pop()!
      if (handledAttemptsDirs.has(dir)) continue
      let entries
      try {
        const safeDir = await resolveContainedRealDir(root, dir)
        if (!safeDir) { skippedFiles++; continue }
        entries = await readdir(safeDir, { withFileTypes: true })
      } catch { skippedFiles++; continue }

      const sortedEntries = entries.sort((a, b) => a.name.localeCompare(b.name))
      const inheritedManifest = manifestByDir.get(dirname(dir))

      // Phase 1 in each cache directory: inspect manifest files first to resolve original source attribution & winning markdownPath.
      let dirManifest: CacheManifestInfo | undefined = inheritedManifest
      const handledManifestFiles = new Set<string>()
      for (const manifestName of ['workwise-result.json', 'result.json', 'metadata.json', 'source.json']) {
        const manifestEntry = sortedEntries.find((e) => e.isFile() && !e.isSymbolicLink() && e.name.toLowerCase() === manifestName)
        if (!manifestEntry) continue
        const manifestPath = join(dir, manifestEntry.name)
        try {
          const safeManifest = await resolveContainedPath({ root, target: manifestPath, mustExist: true, expect: 'file', rejectFinalLink: true })
          if (safeManifest !== manifestPath) { skippedFiles++; continue }
          const read = await readStableTextFile(safeManifest)
          if (read.status === 'skip') continue
          const parsed = parseCacheManifest(read.bytes.toString('utf8'), root)
          if (!parsed) continue
          const resolvedSource = parsed.sourceRelativePath ?? (await resolveBinaryBySha256(parsed.sourceSha256))
          dirManifest = {
            ...dirManifest,
            ...parsed,
            ...(resolvedSource ? { sourceRelativePath: resolvedSource } : {})
          }
          manifestByDir.set(dir, dirManifest)

          if (parsed.markdownPath) {
            const targetCandidate = isAbsolute(parsed.markdownPath)
              ? parsed.markdownPath
              : parsed.markdownPath.startsWith('.workwise/')
                ? join(root, parsed.markdownPath)
                : join(dir, parsed.markdownPath)
            const safeMarkdown = await resolveContainedPath({
              root: parsedCacheRoot,
              target: targetCandidate,
              mustExist: true,
              expect: 'file',
              rejectFinalLink: true
            }).catch(() => null)
            if (safeMarkdown) {
              const sourceRel =
                dirManifest.sourceRelativePath ??
                inferSourceFromFileName(basename(safeMarkdown), binaryCandidates)
              const displayLabel = sourceRel ?? dirManifest.title ?? relative(parsedCacheRoot, safeMarkdown).replaceAll('\\', '/')
              const added = await addParsedCacheDocument(safeMarkdown, {
                sourceRelativePath: sourceRel,
                displayLabel
              })
              if (added) {
                handledManifestFiles.add(safeManifest)
                handledAttemptsDirs.add(join(dir, '.attempts'))
              }
            }
          } else if (parsed.inlineSummaryText && (manifestName === 'workwise-result.json' || manifestName === 'result.json')) {
            const sourceRel = dirManifest.sourceRelativePath
            const displayLabel = sourceRel ?? dirManifest.title ?? relative(parsedCacheRoot, safeManifest).replaceAll('\\', '/')
            const added = await addParsedCacheDocument(safeManifest, {
              sourceRelativePath: sourceRel,
              displayLabel,
              overrideContent: parsed.inlineSummaryText
            })
            if (added) handledManifestFiles.add(safeManifest)
          }
        } catch {
          skippedFiles++
        }
      }

      // Phase 2: walk remaining files & subdirectories inside `.workwise/cache/documents`.
      for (const entry of sortedEntries) {
        if (++scannedEntries > WRITE_DOCUMENT_INDEX_LIMITS.maxEntries) { truncated = true; break }
        const fullPath = join(dir, entry.name)
        if (entry.isSymbolicLink()) { skippedFiles++; continue }
        if (entry.isDirectory()) {
          if (!handledAttemptsDirs.has(fullPath)) cacheStack.push(fullPath)
          continue
        }
        if (!entry.isFile()) continue
        const ext = extname(entry.name).toLowerCase()
        if (!PARSED_CACHE_TEXT_EXTENSIONS.has(ext) && ext !== '.json') continue
        if (documents.length >= WRITE_DOCUMENT_INDEX_LIMITS.maxFiles) { truncated = true; break }

        const safeFile = await resolveContainedPath({ root, target: fullPath, mustExist: true, expect: 'file', rejectFinalLink: true }).catch(() => null)
        if (!safeFile || safeFile !== fullPath) { skippedFiles++; continue }
        if (indexedCachePaths.has(safeFile) || handledManifestFiles.has(safeFile)) continue

        if (ext === '.json') {
          // Skip raw manifest sidecars whose parsed markdown was already found in this folder.
          if (CACHE_MANIFEST_NAMES.has(entry.name.toLowerCase()) && dirManifest?.markdownPath) continue
          const read = await readStableTextFile(safeFile).catch(() => ({ status: 'skip' as const, truncated: false }))
          if (read.status === 'skip') { skippedFiles++; if (read.truncated) truncated = true; continue }
          const parsed = parseCacheManifest(read.bytes.toString('utf8'), root)
          if (!parsed?.inlineSummaryText) continue
          const sourceRel =
            parsed.sourceRelativePath ??
            dirManifest?.sourceRelativePath ??
            (await resolveBinaryBySha256(parsed.sourceSha256)) ??
            inferSourceFromFileName(entry.name, binaryCandidates)
          const displayLabel = sourceRel ?? parsed.title ?? relative(parsedCacheRoot, safeFile).replaceAll('\\', '/')
          await addParsedCacheDocument(safeFile, {
            sourceRelativePath: sourceRel,
            displayLabel,
            overrideContent: parsed.inlineSummaryText
          })
          continue
        }

        const inferredSource =
          inferSourceFromFileName(entry.name, binaryCandidates) ??
          dirManifest?.sourceRelativePath
        const displayLabel = inferredSource ?? dirManifest?.title ?? relative(parsedCacheRoot, safeFile).replaceAll('\\', '/')
        await addParsedCacheDocument(safeFile, {
          sourceRelativePath: inferredSource,
          displayLabel
        })
      }
      if (scannedEntries > WRITE_DOCUMENT_INDEX_LIMITS.maxEntries) break
      if (documents.length >= WRITE_DOCUMENT_INDEX_LIMITS.maxFiles) { if (cacheStack.length) truncated = true; break }
    }
  }

  return {
    index: { workspaceRoot: root, builtAt: Date.now(), documents, skippedFiles, truncated, limits: WRITE_DOCUMENT_INDEX_LIMITS },
    files,
    binaryHashes
  }
}

/** One local source index serves visible search, relations and BM25 retrieval. */
export async function loadWriteDocumentIndex(workspaceRoot: string, options: { forceRefresh?: boolean } = {}): Promise<WriteDocumentIndex> {
  const root = await canonicalizeContainmentRoot(expandHomePath(workspaceRoot))
  const cached = caches.get(root)
  if (!options.forceRefresh && cached && Date.now() - cached.index.builtAt <= MANIFEST_CACHE_MS) return cached.index
  const pending = inFlight.get(root)
  if (pending) return pending
  const epoch = invalidationEpoch
  const operation = buildIndex(root, cached).then((result) => {
    if (epoch === invalidationEpoch) {
      caches.delete(root)
      caches.set(root, result)
      while (caches.size > MAX_CACHED_WORKSPACES) caches.delete(caches.keys().next().value!)
    }
    return result.index
  }).finally(() => { if (inFlight.get(root) === operation) inFlight.delete(root) })
  inFlight.set(root, operation)
  return operation
}
