import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import Database, { type Database as BetterSqliteDatabase } from 'better-sqlite3'
import type {
  LocalKnowledgeChunkV1,
  LocalKnowledgeDocV1,
  LocalKnowledgeFormatV1,
  LocalKnowledgeLayerV1,
  LocalKnowledgeSearchHitV1,
  LocalKnowledgeStatsV1,
  StandardAuthorityTierV1
} from '../contracts/knowledge-library.js'
import { AUTHORITY_TIER_RANK } from './authority-resolver.js'

const CJK_RUN_PATTERN = /[\u3400-\u9fff\uf900-\ufaff]+/g
const ASCII_TOKEN_PATTERN = /[a-z0-9]+(?:[./_-][a-z0-9]+)*/gi

/**
 * Tokenizes mixed Chinese + English + standard-code text into space-delimited
 * tokens compatible with SQLite FTS5 `unicode61`.
 *
 * - Keeps standard codes & ASCII terms intact (`gb`, `50497`, `db33`, `jgj120`)
 * - Emits overlapping CJK bigrams (plus unigrams for 1-char runs) so Chinese
 *   substrings like `抗隆起` match `基坑抗隆起稳定` without needing a native
 *   ICU/jieba SQLite extension.
 */
export function tokenizeForCjkFts(input: string): string {
  const tokens: string[] = []
  const normalized = input.normalize('NFKC').toLowerCase()

  for (const match of normalized.matchAll(ASCII_TOKEN_PATTERN)) {
    const raw = match[0]
    if (!raw) continue
    tokens.push(raw.replace(/[./_-]+/g, ''))
    for (const part of raw.split(/[./_-]+/)) {
      if (part && part !== raw) tokens.push(part)
    }
  }

  for (const match of normalized.matchAll(CJK_RUN_PATTERN)) {
    const run = match[0]
    if (run.length === 1) {
      tokens.push(run)
      continue
    }
    for (let i = 0; i < run.length - 1; i += 1) {
      tokens.push(run.slice(i, i + 2))
    }
  }

  return tokens.join(' ')
}

export function buildFtsMatchQuery(rawQuery: string): string | null {
  const normalized = rawQuery.normalize('NFKC').toLowerCase().trim()
  if (!normalized) return null

  const clauses: string[] = []
  const seen = new Set<string>()
  const pushTerm = (term: string): void => {
    const cleaned = term.replace(/[^a-z0-9\u3400-\u9fff\uf900-\ufaff]/g, '')
    if (!cleaned || seen.has(cleaned)) return
    seen.add(cleaned)
    clauses.push(`"${cleaned}"`)
  }

  for (const match of normalized.matchAll(ASCII_TOKEN_PATTERN)) {
    const raw = match[0]
    const collapsed = raw.replace(/[./_-]+/g, '')
    if (collapsed.length >= 2) {
      pushTerm(collapsed)
    } else if (collapsed.length === 1) {
      pushTerm(collapsed)
    }
  }

  for (const match of normalized.matchAll(CJK_RUN_PATTERN)) {
    const run = match[0]
    if (run.length === 1) {
      pushTerm(run)
    } else {
      for (let i = 0; i < run.length - 1; i += 1) {
        pushTerm(run.slice(i, i + 2))
      }
    }
  }

  if (clauses.length === 0) return null
  // Limit query breadth to keep FTS5 fast on long prompts while staying high-recall
  const limited = clauses.slice(0, 16)
  // For short queries (<= 4 tokens), require all terms (AND) when possible;
  // for longer natural-language queries, use OR so BM25 naturally ranks best overlap.
  return limited.length <= 4 ? limited.join(' AND ') : limited.join(' OR ')
}

function buildSnippet(content: string, query: string, maxLength = 260): string {
  const compact = content.replace(/\s+/g, ' ').trim()
  if (compact.length <= maxLength) return compact
  const terms = query
    .normalize('NFKC')
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 2)
  const lower = compact.toLowerCase()
  let hitIdx = -1
  for (const term of terms) {
    const idx = lower.indexOf(term.toLowerCase())
    if (idx !== -1) {
      hitIdx = idx
      break
    }
  }
  if (hitIdx === -1) {
    // Try 2-char Chinese window fallback
    const cjk = query.match(/[\u3400-\u9fff]{2,}/)
    if (cjk) {
      const idx = compact.indexOf(cjk[0].slice(0, 2))
      if (idx !== -1) hitIdx = idx
    }
  }
  if (hitIdx === -1) return `${compact.slice(0, maxLength)}…`
  const start = Math.max(0, hitIdx - Math.floor(maxLength * 0.35))
  const end = Math.min(compact.length, start + maxLength)
  const prefix = start > 0 ? '…' : ''
  const suffix = end < compact.length ? '…' : ''
  return `${prefix}${compact.slice(start, end)}${suffix}`
}

export interface UpsertLocalDocInput {
  id?: string
  sha256: string
  layer: LocalKnowledgeLayerV1
  projectId?: string
  title: string
  sourcePath: string
  format: LocalKnowledgeFormatV1
  authorityTier: StandardAuthorityTierV1
  standardCode?: string
  regionTag?: string
  pageCount: number
  fileSize: number
  warnings?: string[]
  nowIso?: string
}

export interface UpsertLocalChunkInput {
  chunkIndex: number
  pageNumber?: number
  headingPath?: string[]
  content: string
  charOffset: number
}

export interface ListLocalDocsFilter {
  layer?: LocalKnowledgeLayerV1 | 'all'
  projectId?: string
  includePersonalWithProject?: boolean
  authorityTier?: StandardAuthorityTierV1
}

export interface SearchLocalKnowledgeInput {
  query: string
  layer?: LocalKnowledgeLayerV1 | 'all'
  projectId?: string
  authorityTier?: StandardAuthorityTierV1
  limit?: number
}

export interface UpdateLocalDocMetaPatch {
  title?: string
  authorityTier?: StandardAuthorityTierV1
  standardCode?: string | null
  regionTag?: string | null
  layer?: LocalKnowledgeLayerV1
  projectId?: string | null
}

export interface PageCacheEntry {
  docSha256: string
  pageNumber: number
  imagePath: string
  width: number
  height: number
  scale: number
  createdAt: string
}

interface DocRow {
  id: string
  sha256: string
  layer: LocalKnowledgeLayerV1
  project_scope: string
  title: string
  source_path: string
  format: LocalKnowledgeFormatV1
  authority_tier: StandardAuthorityTierV1
  standard_code: string | null
  region_tag: string | null
  page_count: number
  chunk_count: number
  file_size: number
  indexed_at: string
  updated_at: string
  warnings_json: string
}

interface ChunkRow {
  id: string
  doc_id: string
  chunk_index: number
  page_number: number | null
  heading_path_json: string
  content: string
  char_offset: number
}

interface SearchRow extends DocRow {
  chunk_id: string
  page_number: number | null
  heading_path_json: string
  content: string
  bm25_rank: number
}

function rowToDoc(row: DocRow): LocalKnowledgeDocV1 {
  let warnings: string[] = []
  try {
    const parsed = JSON.parse(row.warnings_json)
    if (Array.isArray(parsed)) warnings = parsed.filter((item): item is string => typeof item === 'string')
  } catch { /* ignore */ }
  return {
    id: row.id,
    sha256: row.sha256,
    layer: row.layer,
    ...(row.project_scope ? { projectId: row.project_scope } : {}),
    title: row.title,
    sourcePath: row.source_path,
    format: row.format,
    authorityTier: row.authority_tier,
    ...(row.standard_code ? { standardCode: row.standard_code } : {}),
    ...(row.region_tag ? { regionTag: row.region_tag } : {}),
    pageCount: row.page_count,
    chunkCount: row.chunk_count,
    fileSize: row.file_size,
    indexedAt: row.indexed_at,
    updatedAt: row.updated_at,
    warnings
  }
}

function rowToChunk(row: ChunkRow): LocalKnowledgeChunkV1 {
  let headingPath: string[] = []
  try {
    const parsed = JSON.parse(row.heading_path_json)
    if (Array.isArray(parsed)) headingPath = parsed.filter((item): item is string => typeof item === 'string')
  } catch { /* ignore */ }
  return {
    id: row.id,
    docId: row.doc_id,
    chunkIndex: row.chunk_index,
    ...(row.page_number !== null ? { pageNumber: row.page_number } : {}),
    headingPath,
    content: row.content,
    charOffset: row.char_offset
  }
}

function normalizeProjectScope(layer: LocalKnowledgeLayerV1, projectId?: string | null): string {
  if (layer !== 'local_project') return ''
  return projectId?.trim() ?? ''
}

export class LocalKnowledgeStore {
  private readonly db: BetterSqliteDatabase
  readonly sqlitePath: string

  constructor(sqlitePath: string) {
    this.sqlitePath = resolve(sqlitePath)
    mkdirSync(dirname(this.sqlitePath), { recursive: true })
    this.db = new Database(this.sqlitePath)
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('busy_timeout = 5000')
    this.db.pragma('foreign_keys = ON')
    this.migrate()
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS kb_documents (
        id TEXT PRIMARY KEY,
        sha256 TEXT NOT NULL,
        layer TEXT NOT NULL CHECK(layer IN ('local_personal', 'local_project')),
        project_scope TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL,
        source_path TEXT NOT NULL,
        format TEXT NOT NULL CHECK(format IN ('pdf', 'md', 'txt', 'docx')),
        authority_tier TEXT NOT NULL CHECK(authority_tier IN ('district', 'municipal', 'provincial', 'national', 'internal')),
        standard_code TEXT,
        region_tag TEXT,
        page_count INTEGER NOT NULL DEFAULT 0,
        chunk_count INTEGER NOT NULL DEFAULT 0,
        file_size INTEGER NOT NULL DEFAULT 0,
        indexed_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        warnings_json TEXT NOT NULL DEFAULT '[]',
        UNIQUE(sha256, layer, project_scope)
      );

      CREATE INDEX IF NOT EXISTS idx_kb_documents_layer_project
        ON kb_documents(layer, project_scope, updated_at DESC);

      CREATE INDEX IF NOT EXISTS idx_kb_documents_sha256
        ON kb_documents(sha256);

      CREATE TABLE IF NOT EXISTS kb_chunks (
        id TEXT PRIMARY KEY,
        doc_id TEXT NOT NULL REFERENCES kb_documents(id) ON DELETE CASCADE,
        chunk_index INTEGER NOT NULL,
        page_number INTEGER,
        heading_path_json TEXT NOT NULL DEFAULT '[]',
        content TEXT NOT NULL,
        search_tokens TEXT NOT NULL,
        char_offset INTEGER NOT NULL DEFAULT 0
      );

      CREATE INDEX IF NOT EXISTS idx_kb_chunks_doc_page
        ON kb_chunks(doc_id, page_number, chunk_index);

      CREATE VIRTUAL TABLE IF NOT EXISTS kb_chunks_fts USING fts5(
        chunk_id UNINDEXED,
        doc_id UNINDEXED,
        title,
        heading,
        search_tokens,
        tokenize='unicode61'
      );

      CREATE TABLE IF NOT EXISTS kb_page_cache (
        doc_sha256 TEXT NOT NULL,
        page_number INTEGER NOT NULL,
        image_path TEXT NOT NULL,
        width INTEGER NOT NULL DEFAULT 0,
        height INTEGER NOT NULL DEFAULT 0,
        scale REAL NOT NULL DEFAULT 1.5,
        created_at TEXT NOT NULL,
        PRIMARY KEY (doc_sha256, page_number)
      );
    `)
  }

  close(): void {
    this.db.close()
  }

  upsertDocument(
    input: UpsertLocalDocInput,
    chunks: readonly UpsertLocalChunkInput[]
  ): { doc: LocalKnowledgeDocV1; deduplicated: boolean } {
    const now = input.nowIso ?? new Date().toISOString()
    const projectScope = normalizeProjectScope(input.layer, input.projectId)

    const run = this.db.transaction(() => {
      const existing = this.db
        .prepare('SELECT id, indexed_at FROM kb_documents WHERE sha256 = ? AND layer = ? AND project_scope = ?')
        .get(input.sha256, input.layer, projectScope) as { id: string; indexed_at: string } | undefined

      const docId = existing?.id ?? input.id ?? `lkd_${createHash('sha256').update(`${input.sha256}:${input.layer}:${projectScope}:${randomUUID()}`).digest('hex').slice(0, 16)}`
      const indexedAt = existing?.indexed_at ?? now

      if (existing) {
        this.db.prepare('DELETE FROM kb_chunks_fts WHERE doc_id = ?').run(docId)
        this.db.prepare('DELETE FROM kb_chunks WHERE doc_id = ?').run(docId)
        this.db
          .prepare(`
            UPDATE kb_documents
            SET title = ?, source_path = ?, format = ?, authority_tier = ?,
                standard_code = ?, region_tag = ?, page_count = ?, chunk_count = ?,
                file_size = ?, updated_at = ?, warnings_json = ?
            WHERE id = ?
          `)
          .run(
            input.title.trim(),
            input.sourcePath,
            input.format,
            input.authorityTier,
            input.standardCode?.trim() || null,
            input.regionTag?.trim() || null,
            input.pageCount,
            chunks.length,
            input.fileSize,
            now,
            JSON.stringify(input.warnings ?? []),
            docId
          )
      } else {
        this.db
          .prepare(`
            INSERT INTO kb_documents (
              id, sha256, layer, project_scope, title, source_path, format,
              authority_tier, standard_code, region_tag, page_count, chunk_count,
              file_size, indexed_at, updated_at, warnings_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            docId,
            input.sha256,
            input.layer,
            projectScope,
            input.title.trim(),
            input.sourcePath,
            input.format,
            input.authorityTier,
            input.standardCode?.trim() || null,
            input.regionTag?.trim() || null,
            input.pageCount,
            chunks.length,
            input.fileSize,
            indexedAt,
            now,
            JSON.stringify(input.warnings ?? [])
          )
      }

      const insertChunk = this.db.prepare(`
        INSERT INTO kb_chunks (id, doc_id, chunk_index, page_number, heading_path_json, content, search_tokens, char_offset)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      const insertFts = this.db.prepare(`
        INSERT INTO kb_chunks_fts (chunk_id, doc_id, title, heading, search_tokens)
        VALUES (?, ?, ?, ?, ?)
      `)

      const titleTokens = tokenizeForCjkFts(`${input.title} ${input.standardCode ?? ''} ${input.regionTag ?? ''}`)
      for (const chunk of chunks) {
        const chunkId = `${docId}#${chunk.chunkIndex}`
        const headingPath = chunk.headingPath ?? []
        const headingTokens = tokenizeForCjkFts(headingPath.join(' '))
        const contentTokens = tokenizeForCjkFts(chunk.content)
        insertChunk.run(
          chunkId,
          docId,
          chunk.chunkIndex,
          chunk.pageNumber ?? null,
          JSON.stringify(headingPath),
          chunk.content,
          contentTokens,
          chunk.charOffset
        )
        insertFts.run(chunkId, docId, titleTokens, headingTokens, contentTokens)
      }

      const saved = this.db.prepare('SELECT * FROM kb_documents WHERE id = ?').get(docId) as DocRow
      return {
        doc: rowToDoc(saved),
        deduplicated: Boolean(existing)
      }
    })

    return run()
  }

  getDocument(docId: string): LocalKnowledgeDocV1 | null {
    const row = this.db.prepare('SELECT * FROM kb_documents WHERE id = ?').get(docId) as DocRow | undefined
    return row ? rowToDoc(row) : null
  }

  listDocuments(filter: ListLocalDocsFilter = {}): LocalKnowledgeDocV1[] {
    const clauses: string[] = []
    const params: unknown[] = []

    const layer = filter.layer ?? 'all'
    if (layer === 'local_personal') {
      clauses.push("layer = 'local_personal'")
    } else if (layer === 'local_project') {
      clauses.push("layer = 'local_project'")
      if (filter.projectId?.trim()) {
        clauses.push('project_scope = ?')
        params.push(filter.projectId.trim())
      }
    } else if (filter.projectId?.trim()) {
      if (filter.includePersonalWithProject !== false) {
        clauses.push("(layer = 'local_personal' OR (layer = 'local_project' AND project_scope = ?))")
        params.push(filter.projectId.trim())
      } else {
        clauses.push("(layer = 'local_project' AND project_scope = ?)")
        params.push(filter.projectId.trim())
      }
    }

    if (filter.authorityTier) {
      clauses.push('authority_tier = ?')
      params.push(filter.authorityTier)
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.db
      .prepare(`SELECT * FROM kb_documents ${where} ORDER BY updated_at DESC, title ASC`)
      .all(...params) as DocRow[]
    return rows.map(rowToDoc)
  }

  updateDocumentMeta(docId: string, patch: UpdateLocalDocMetaPatch): LocalKnowledgeDocV1 | null {
    const existing = this.getDocument(docId)
    if (!existing) return null
    const now = new Date().toISOString()
    const nextLayer = patch.layer ?? existing.layer
    const nextProjectScope =
      patch.projectId !== undefined
        ? normalizeProjectScope(nextLayer, patch.projectId)
        : normalizeProjectScope(nextLayer, existing.projectId)
    const nextTitle = patch.title?.trim() || existing.title
    const nextTier = patch.authorityTier ?? existing.authorityTier
    const nextCode = patch.standardCode === undefined ? (existing.standardCode ?? null) : (patch.standardCode?.trim() || null)
    const nextRegion = patch.regionTag === undefined ? (existing.regionTag ?? null) : (patch.regionTag?.trim() || null)

    const tx = this.db.transaction(() => {
      this.db
        .prepare(`
          UPDATE kb_documents
          SET title = ?, authority_tier = ?, standard_code = ?, region_tag = ?,
              layer = ?, project_scope = ?, updated_at = ?
          WHERE id = ?
        `)
        .run(nextTitle, nextTier, nextCode, nextRegion, nextLayer, nextProjectScope, now, docId)

      // Keep FTS title tokens in sync when title/code/region changes
      const titleTokens = tokenizeForCjkFts(`${nextTitle} ${nextCode ?? ''} ${nextRegion ?? ''}`)
      this.db.prepare('UPDATE kb_chunks_fts SET title = ? WHERE doc_id = ?').run(titleTokens, docId)
    })
    tx()
    return this.getDocument(docId)
  }

  deleteDocument(docId: string): { deleted: boolean; sha256?: string; remainingRefsForSha256: number } {
    const existing = this.db.prepare('SELECT sha256 FROM kb_documents WHERE id = ?').get(docId) as { sha256: string } | undefined
    if (!existing) return { deleted: false, remainingRefsForSha256: 0 }

    const tx = this.db.transaction(() => {
      this.db.prepare('DELETE FROM kb_chunks_fts WHERE doc_id = ?').run(docId)
      this.db.prepare('DELETE FROM kb_documents WHERE id = ?').run(docId)
      const countRow = this.db
        .prepare('SELECT COUNT(*) as cnt FROM kb_documents WHERE sha256 = ?')
        .get(existing.sha256) as { cnt: number }
      if (countRow.cnt === 0) {
        this.db.prepare('DELETE FROM kb_page_cache WHERE doc_sha256 = ?').run(existing.sha256)
      }
      return countRow.cnt
    })
    const remainingRefsForSha256 = tx()
    return { deleted: true, sha256: existing.sha256, remainingRefsForSha256 }
  }

  getDocumentChunks(
    docId: string,
    options: { pageNumber?: number; limit?: number; offset?: number } = {}
  ): LocalKnowledgeChunkV1[] {
    const clauses = ['doc_id = ?']
    const params: unknown[] = [docId]
    if (typeof options.pageNumber === 'number') {
      clauses.push('page_number = ?')
      params.push(options.pageNumber)
    }
    const limit = Math.max(1, Math.min(200, options.limit ?? 50))
    const offset = Math.max(0, options.offset ?? 0)
    params.push(limit, offset)

    const rows = this.db
      .prepare(`
        SELECT id, doc_id, chunk_index, page_number, heading_path_json, content, char_offset
        FROM kb_chunks
        WHERE ${clauses.join(' AND ')}
        ORDER BY chunk_index ASC
        LIMIT ? OFFSET ?
      `)
      .all(...params) as ChunkRow[]
    return rows.map(rowToChunk)
  }

  search(input: SearchLocalKnowledgeInput): LocalKnowledgeSearchHitV1[] {
    const matchExpr = buildFtsMatchQuery(input.query)
    if (!matchExpr) return []

    const limit = Math.max(1, Math.min(30, input.limit ?? 8))
    const clauses: string[] = ['kb_chunks_fts MATCH ?']
    const params: unknown[] = [matchExpr]

    const layer = input.layer ?? 'all'
    if (layer === 'local_personal') {
      clauses.push("d.layer = 'local_personal'")
    } else if (layer === 'local_project') {
      clauses.push("d.layer = 'local_project'")
      if (input.projectId?.trim()) {
        clauses.push('d.project_scope = ?')
        params.push(input.projectId.trim())
      }
    } else if (input.projectId?.trim()) {
      clauses.push("(d.layer = 'local_personal' OR (d.layer = 'local_project' AND d.project_scope = ?))")
      params.push(input.projectId.trim())
    }

    if (input.authorityTier) {
      clauses.push('d.authority_tier = ?')
      params.push(input.authorityTier)
    }

    const fetchLimit = Math.min(60, limit * 4)
    params.push(fetchLimit)

    const runQuery = (expr: string): SearchRow[] => {
      const bound = [...params]
      bound[0] = expr
      return this.db
        .prepare(`
          SELECT
            d.*,
            c.id AS chunk_id,
            c.page_number,
            c.heading_path_json,
            c.content,
            bm25(kb_chunks_fts, 3.0, 1.5, 1.0) AS bm25_rank
          FROM kb_chunks_fts
          JOIN kb_chunks c ON c.id = kb_chunks_fts.chunk_id
          JOIN kb_documents d ON d.id = c.doc_id
          WHERE ${clauses.join(' AND ')}
          ORDER BY bm25_rank ASC
          LIMIT ?
        `)
        .all(...bound) as SearchRow[]
    }

    let rows = runQuery(matchExpr)
    // If strict AND yielded no hits for a multi-term query, broaden smoothly to OR
    if (rows.length === 0 && matchExpr.includes(' AND ')) {
      rows = runQuery(matchExpr.replaceAll(' AND ', ' OR '))
    }

    const hits: LocalKnowledgeSearchHitV1[] = rows.map((row) => {
      const authorityRank = AUTHORITY_TIER_RANK[row.authority_tier]
      // bm25() in SQLite FTS5 is negative (more negative = stronger match)
      const baseRelevance = Math.max(0.05, Math.min(10, -row.bm25_rank))
      // Modest authority-tier boost (district +20%, municipal +15%, provincial +10%, national +5%, internal 0%)
      const authorityBoost = 1 + (5 - authorityRank) * 0.05
      // Slight project-layer boost when scoped to the current project
      const projectBoost = row.layer === 'local_project' ? 1.08 : 1.0
      const score = Number((baseRelevance * authorityBoost * projectBoost).toFixed(4))

      let headingPath: string[] = []
      try {
        const parsed = JSON.parse(row.heading_path_json)
        if (Array.isArray(parsed)) headingPath = parsed.filter((item): item is string => typeof item === 'string')
      } catch { /* ignore */ }

      return {
        docId: row.id,
        chunkId: row.chunk_id,
        docTitle: row.title,
        sourcePath: row.source_path,
        format: row.format,
        layer: row.layer,
        ...(row.project_scope ? { projectId: row.project_scope } : {}),
        authorityTier: row.authority_tier,
        authorityRank,
        ...(row.standard_code ? { standardCode: row.standard_code } : {}),
        ...(row.region_tag ? { regionTag: row.region_tag } : {}),
        ...(row.page_number !== null ? { pageNumber: row.page_number } : {}),
        headingPath,
        snippet: buildSnippet(row.content, input.query),
        score,
        pageImageAvailable: row.format === 'pdf' && row.page_number !== null
      }
    })

    hits.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score
      return a.authorityRank - b.authorityRank
    })

    return hits.slice(0, limit)
  }

  getPageCache(docSha256: string, pageNumber: number): PageCacheEntry | null {
    const row = this.db
      .prepare('SELECT * FROM kb_page_cache WHERE doc_sha256 = ? AND page_number = ?')
      .get(docSha256, pageNumber) as {
        doc_sha256: string
        page_number: number
        image_path: string
        width: number
        height: number
        scale: number
        created_at: string
      } | undefined
    if (!row) return null
    return {
      docSha256: row.doc_sha256,
      pageNumber: row.page_number,
      imagePath: row.image_path,
      width: row.width,
      height: row.height,
      scale: row.scale,
      createdAt: row.created_at
    }
  }

  setPageCache(entry: PageCacheEntry): void {
    this.db
      .prepare(`
        INSERT INTO kb_page_cache (doc_sha256, page_number, image_path, width, height, scale, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(doc_sha256, page_number) DO UPDATE SET
          image_path = excluded.image_path,
          width = excluded.width,
          height = excluded.height,
          scale = excluded.scale,
          created_at = excluded.created_at
      `)
      .run(
        entry.docSha256,
        entry.pageNumber,
        entry.imagePath,
        entry.width,
        entry.height,
        entry.scale,
        entry.createdAt
      )
  }

  getStats(projectId?: string): LocalKnowledgeStatsV1 {
    const personal = this.db
      .prepare("SELECT COUNT(*) as docs, COALESCE(SUM(chunk_count), 0) as chunks, COALESCE(SUM(page_count), 0) as pages FROM kb_documents WHERE layer = 'local_personal'")
      .get() as { docs: number; chunks: number; pages: number }

    const project = projectId?.trim()
      ? (this.db
          .prepare("SELECT COUNT(*) as docs, COALESCE(SUM(chunk_count), 0) as chunks, COALESCE(SUM(page_count), 0) as pages FROM kb_documents WHERE layer = 'local_project' AND project_scope = ?")
          .get(projectId.trim()) as { docs: number; chunks: number; pages: number })
      : (this.db
          .prepare("SELECT COUNT(*) as docs, COALESCE(SUM(chunk_count), 0) as chunks, COALESCE(SUM(page_count), 0) as pages FROM kb_documents WHERE layer = 'local_project'")
          .get() as { docs: number; chunks: number; pages: number })

    return {
      totalDocs: personal.docs + project.docs,
      personalDocs: personal.docs,
      projectDocs: project.docs,
      totalChunks: personal.chunks + project.chunks,
      totalPages: personal.pages + project.pages
    }
  }
}
