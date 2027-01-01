import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { dialog, type BrowserWindow } from 'electron'
import JSZip from 'jszip'
import {
  LocalKnowledgeStore,
  detectLocalKnowledgeFormat,
  indexLocalDocumentIntoStore,
  resolveStandardAuthority,
  sha256Buffer
} from '../../../kun/src/knowledge/index'
import type {
  LocalKnowledgeDoc,
  LocalKnowledgeDocChunksResult,
  LocalKnowledgeImportError,
  LocalKnowledgeImportResult,
  LocalKnowledgeLayer,
  LocalKnowledgeListResult,
  LocalKnowledgePageImageResult,
  LocalKnowledgeSearchResult,
  StandardAuthorityTier
} from '../../shared/local-knowledge'
import { analyzePdfDocument, renderPdfPageToPng } from './pdf-document-service'

const MAX_IMPORT_FILE_BYTES = 64 * 1024 * 1024
const MAX_FOLDER_SCAN_FILES = 120
const MAX_FOLDER_SCAN_DEPTH = 4

export function resolveLocalKnowledgeRoot(workwiseHome?: string): string {
  const explicit = process.env.WORKWISE_KNOWLEDGE_DIR?.trim()
  if (explicit) return resolve(explicit)
  const home = workwiseHome?.trim() || join(homedir(), '.workwise')
  return resolve(join(home, 'knowledge'))
}

async function extractDocxPlainText(bytes: Buffer): Promise<string> {
  const archive = await JSZip.loadAsync(bytes)
  const xmlEntry = archive.file('word/document.xml')
  if (!xmlEntry) return ''
  const xml = await xmlEntry.async('string')
  const paragraphs: string[] = []
  for (const paraMatch of xml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)) {
    const inner = paraMatch[1] ?? ''
    const parts: string[] = []
    for (const textMatch of inner.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)) {
      parts.push(
        (textMatch[1] ?? '')
          .replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .replace(/&apos;/g, "'")
      )
    }
    const line = parts.join('').replace(/\s+/g, ' ').trim()
    if (line) paragraphs.push(line)
  }
  return paragraphs.join('\n\n')
}

async function expandImportPaths(paths: readonly string[]): Promise<string[]> {
  const files: string[] = []
  const visited = new Set<string>()

  const walk = async (target: string, depth: number): Promise<void> => {
    if (files.length >= MAX_FOLDER_SCAN_FILES) return
    const abs = resolve(target)
    if (visited.has(abs)) return
    visited.add(abs)
    let info
    try {
      info = await stat(abs)
    } catch {
      return
    }
    if (info.isFile()) {
      files.push(abs)
      return
    }
    if (info.isDirectory() && depth < MAX_FOLDER_SCAN_DEPTH) {
      let entries
      try {
        entries = await readdir(abs, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue
        if (files.length >= MAX_FOLDER_SCAN_FILES) break
        await walk(join(abs, entry.name), depth + 1)
      }
    }
  }

  for (const p of paths) {
    if (files.length >= MAX_FOLDER_SCAN_FILES) break
    await walk(p, 0)
  }
  return files
}

function isPathInsideRoot(candidatePath: string, rootDir: string): boolean {
  const rel = relative(resolve(rootDir), resolve(candidatePath))
  return Boolean(rel) && !rel.startsWith('..') && !isAbsolute(rel)
}

export class LocalKnowledgeService {
  private store: LocalKnowledgeStore | null = null
  private readonly knowledgeRoot: string
  private readonly sqlitePath: string
  private readonly pageCacheRoot: string

  constructor(options: { workwiseHome?: string; knowledgeRoot?: string } = {}) {
    this.knowledgeRoot = options.knowledgeRoot
      ? resolve(options.knowledgeRoot)
      : resolveLocalKnowledgeRoot(options.workwiseHome)
    this.sqlitePath = join(this.knowledgeRoot, 'library.sqlite')
    this.pageCacheRoot = join(this.knowledgeRoot, 'page-cache')
  }

  private ensureStore(): LocalKnowledgeStore {
    if (!this.store) {
      this.store = new LocalKnowledgeStore(this.sqlitePath)
    }
    return this.store
  }

  close(): void {
    this.store?.close()
    this.store = null
  }

  listDocs(input: {
    layer?: LocalKnowledgeLayer | 'all'
    projectId?: string
    authorityTier?: StandardAuthorityTier
  } = {}): LocalKnowledgeListResult {
    const store = this.ensureStore()
    return {
      docs: store.listDocuments({
        layer: input.layer ?? 'all',
        projectId: input.projectId,
        authorityTier: input.authorityTier
      }),
      stats: store.getStats(input.projectId)
    }
  }

  async importFiles(input: {
    paths: readonly string[]
    layer: LocalKnowledgeLayer
    projectId?: string
    authorityTier?: StandardAuthorityTier
    regionTag?: string
  }): Promise<LocalKnowledgeImportResult> {
    const store = this.ensureStore()
    const expanded = await expandImportPaths(input.paths)
    const imported: LocalKnowledgeDoc[] = []
    const deduplicated: LocalKnowledgeDoc[] = []
    const skipped: string[] = []
    const errors: LocalKnowledgeImportError[] = []

    for (const filePath of expanded) {
      const format = detectLocalKnowledgeFormat(filePath)
      if (!format) {
        skipped.push(filePath)
        continue
      }
      try {
        const info = await stat(filePath)
        if (!info.isFile()) {
          skipped.push(filePath)
          continue
        }
        if (info.size > MAX_IMPORT_FILE_BYTES) {
          errors.push({ path: filePath, reason: '单个文件超过 64 MB 导入上限，请拆分后再导入。' })
          continue
        }
        const bytes = await readFile(filePath)
        const sha256 = sha256Buffer(bytes)

        if (format === 'pdf') {
          const analyzed = await analyzePdfDocument(filePath)
          const warnings = [...analyzed.warnings]
          if (!analyzed.searchable) {
            warnings.push('该 PDF 为扫描件或无文本层，仍支持按页码查看高清原图。')
          }
          const result = indexLocalDocumentIntoStore(store, {
            sourcePath: filePath,
            fileSize: info.size,
            sha256,
            format: 'pdf',
            layer: input.layer,
            projectId: input.projectId,
            authorityTier: input.authorityTier,
            regionTag: input.regionTag,
            pdfPages: analyzed.pages,
            pageCount: analyzed.pageCount,
            warnings
          })
          if (result.deduplicated) deduplicated.push(result.doc)
          else imported.push(result.doc)
        } else if (format === 'docx') {
          const textContent = await extractDocxPlainText(bytes)
          const result = indexLocalDocumentIntoStore(store, {
            sourcePath: filePath,
            fileSize: info.size,
            sha256,
            format: 'docx',
            layer: input.layer,
            projectId: input.projectId,
            authorityTier: input.authorityTier,
            regionTag: input.regionTag,
            textContent,
            pageCount: 1
          })
          if (result.deduplicated) deduplicated.push(result.doc)
          else imported.push(result.doc)
        } else {
          const textContent = bytes.toString('utf8')
          const result = indexLocalDocumentIntoStore(store, {
            sourcePath: filePath,
            fileSize: info.size,
            sha256,
            format,
            layer: input.layer,
            projectId: input.projectId,
            authorityTier: input.authorityTier,
            regionTag: input.regionTag,
            textContent,
            pageCount: 1
          })
          if (result.deduplicated) deduplicated.push(result.doc)
          else imported.push(result.doc)
        }
      } catch (error) {
        errors.push({
          path: filePath,
          reason: error instanceof Error ? error.message : String(error)
        })
      }
    }

    return {
      imported,
      deduplicated,
      skipped,
      errors,
      stats: store.getStats(input.projectId)
    }
  }

  async pickAndImport(input: {
    ownerWindow?: BrowserWindow | null
    showOpenDialog?: (options: Electron.OpenDialogOptions) => Promise<Electron.OpenDialogReturnValue>
    layer: LocalKnowledgeLayer
    projectId?: string
    authorityTier?: StandardAuthorityTier
    regionTag?: string
    allowFolders?: boolean
  }): Promise<LocalKnowledgeImportResult> {
    const properties: Array<'openFile' | 'openDirectory' | 'multiSelections'> = input.allowFolders
      ? ['openDirectory', 'multiSelections']
      : ['openFile', 'multiSelections']

    const dialogOptions: Electron.OpenDialogOptions = {
      title: input.allowFolders ? '选择工程资料文件夹导入本地知识库' : '选择 PDF / 文档导入本地知识库',
      properties,
      ...(input.allowFolders
        ? {}
        : {
            filters: [
              { name: '工程文档 (PDF, Markdown, TXT, DOCX)', extensions: ['pdf', 'md', 'markdown', 'txt', 'docx'] }
            ]
          })
    }

    const picked = input.showOpenDialog
      ? await input.showOpenDialog(dialogOptions)
      : input.ownerWindow
        ? await dialog.showOpenDialog(input.ownerWindow, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions)

    if (picked.canceled || picked.filePaths.length === 0) {
      const store = this.ensureStore()
      return {
        cancelled: true,
        imported: [],
        deduplicated: [],
        skipped: [],
        errors: [],
        stats: store.getStats(input.projectId)
      }
    }

    return this.importFiles({
      paths: picked.filePaths,
      layer: input.layer,
      projectId: input.projectId,
      authorityTier: input.authorityTier,
      regionTag: input.regionTag
    })
  }

  updateDocMeta(input: {
    docId: string
    title?: string
    authorityTier?: StandardAuthorityTier
    standardCode?: string | null
    regionTag?: string | null
    layer?: LocalKnowledgeLayer
    projectId?: string | null
  }): LocalKnowledgeDoc | null {
    return this.ensureStore().updateDocumentMeta(input.docId, input)
  }

  async deleteDoc(docId: string, projectId?: string): Promise<{ deleted: boolean; stats: LocalKnowledgeListResult['stats'] }> {
    const store = this.ensureStore()
    const result = store.deleteDocument(docId)
    if (result.deleted && result.sha256 && result.remainingRefsForSha256 === 0) {
      const cacheDir = join(this.pageCacheRoot, result.sha256)
      if (isPathInsideRoot(cacheDir, this.pageCacheRoot)) {
        await rm(cacheDir, { recursive: true, force: true }).catch(() => undefined)
      }
    }
    return {
      deleted: result.deleted,
      stats: store.getStats(projectId)
    }
  }

  search(input: {
    query: string
    layer?: LocalKnowledgeLayer | 'all'
    projectId?: string
    projectRegion?: string
    authorityTier?: StandardAuthorityTier
    limit?: number
  }): LocalKnowledgeSearchResult {
    const store = this.ensureStore()
    const hits = store.search({
      query: input.query,
      layer: input.layer ?? 'all',
      projectId: input.projectId,
      authorityTier: input.authorityTier,
      limit: input.limit ?? 12
    })

    const seenDocs = new Set<string>()
    const candidates = hits.flatMap((hit) => {
      if (seenDocs.has(hit.docId)) return []
      seenDocs.add(hit.docId)
      return [{
        id: hit.docId,
        title: hit.docTitle,
        standardCode: hit.standardCode,
        authorityTier: hit.authorityTier,
        regionTag: hit.regionTag,
        status: 'active' as const,
        sourceLayer: hit.layer,
        summary: hit.snippet.slice(0, 180)
      }]
    })

    const authorityResolution =
      candidates.length > 0
        ? resolveStandardAuthority(candidates, { projectRegion: input.projectRegion })
        : undefined

    return {
      query: input.query,
      hits,
      ...(authorityResolution ? { authorityResolution } : {})
    }
  }

  getDocChunks(input: {
    docId: string
    pageNumber?: number
    limit?: number
    offset?: number
  }): LocalKnowledgeDocChunksResult {
    const store = this.ensureStore()
    const doc = store.getDocument(input.docId)
    if (!doc) return { doc: null, chunks: [] }
    const chunks = store.getDocumentChunks(input.docId, {
      pageNumber: input.pageNumber,
      limit: input.limit ?? 60,
      offset: input.offset ?? 0
    })
    return { doc, chunks }
  }

  async getPageImage(input: {
    docId: string
    pageNumber: number
    scale?: number
  }): Promise<LocalKnowledgePageImageResult> {
    const store = this.ensureStore()
    const doc = store.getDocument(input.docId)
    if (!doc) {
      return {
        ok: false,
        docId: input.docId,
        pageNumber: input.pageNumber,
        pageCount: 0,
        error: '未找到对应的本地知识库文档。'
      }
    }
    if (doc.format !== 'pdf') {
      return {
        ok: false,
        docId: doc.id,
        pageNumber: 1,
        pageCount: doc.pageCount,
        error: '仅 PDF 文档支持原页图片渲染，请在文本切片视图中查阅正文。'
      }
    }

    const safePage = Math.max(1, Math.min(Math.max(1, doc.pageCount), Math.floor(input.pageNumber)))
    const requestedScale = Math.max(0.75, Math.min(2.5, input.scale ?? 1.5))

    const cached = store.getPageCache(doc.sha256, safePage)
    if (
      cached &&
      Math.abs(cached.scale - requestedScale) < 0.05 &&
      isPathInsideRoot(cached.imagePath, this.pageCacheRoot) &&
      existsSync(cached.imagePath)
    ) {
      try {
        const pngBytes = await readFile(cached.imagePath)
        return {
          ok: true,
          docId: doc.id,
          pageNumber: safePage,
          pageCount: doc.pageCount,
          width: cached.width,
          height: cached.height,
          scale: cached.scale,
          cached: true,
          dataUrl: `data:image/png;base64,${pngBytes.toString('base64')}`
        }
      } catch {
        // Fall through to re-render
      }
    }

    if (!existsSync(doc.sourcePath)) {
      return {
        ok: false,
        docId: doc.id,
        pageNumber: safePage,
        pageCount: doc.pageCount,
        error: '本地 PDF 原文件已移动或删除，无法渲染原页图片；可切换至「文本切片视图」查阅已索引正文。'
      }
    }

    try {
      const rendered = await renderPdfPageToPng(doc.sourcePath, safePage, { scale: requestedScale })
      const cacheDir = join(this.pageCacheRoot, doc.sha256)
      await mkdir(cacheDir, { recursive: true })
      const imagePath = join(cacheDir, `p${rendered.page}.png`)
      if (isPathInsideRoot(imagePath, this.pageCacheRoot)) {
        await writeFile(imagePath, rendered.pngBuffer)
        store.setPageCache({
          docSha256: doc.sha256,
          pageNumber: rendered.page,
          imagePath,
          width: rendered.width,
          height: rendered.height,
          scale: rendered.scale,
          createdAt: new Date().toISOString()
        })
      }
      return {
        ok: true,
        docId: doc.id,
        pageNumber: rendered.page,
        pageCount: rendered.pageCount,
        width: rendered.width,
        height: rendered.height,
        scale: rendered.scale,
        cached: false,
        dataUrl: `data:image/png;base64,${rendered.pngBuffer.toString('base64')}`
      }
    } catch (error) {
      return {
        ok: false,
        docId: doc.id,
        pageNumber: safePage,
        pageCount: doc.pageCount,
        error: error instanceof Error ? error.message : 'PDF 原页渲染失败。'
      }
    }
  }
}
