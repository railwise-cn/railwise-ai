import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import Database, { type Database as BetterSqliteDatabase } from 'better-sqlite3'
import type {
  EmbeddingProviderKindV1,
  EmbeddingStatusV1,
  LocalKnowledgeChunkV1,
  LocalKnowledgeDocV1,
  LocalKnowledgeFormatV1,
  LocalKnowledgeLayerV1,
  LocalKnowledgeSearchHitV1,
  LocalKnowledgeStatsV1,
  OrgKnowledgePackRecordV1,
  StandardAuthorityTierV1
} from '../contracts/knowledge-library.js'
import { AUTHORITY_TIER_RANK } from './authority-resolver.js'
import {
  BUILTIN_SEMANTIC_DIMS,
  BUILTIN_SEMANTIC_MODEL_ID,
  BUILTIN_SEMANTIC_PROVIDER_ID,
  HYBRID_RRF_K,
  computeBuiltinSemanticEmbedding,
  cosineSimilarityNormalized,
  deserializeFloat32Vector,
  fuseReciprocalRank,
  serializeFloat32Vector
} from './embedding-engine.js'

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
  packId?: string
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
  packId?: string
  includePersonalWithProject?: boolean
  includeDisabledOrgPacks?: boolean
  authorityTier?: StandardAuthorityTierV1
}

export interface SearchLocalKnowledgeInput {
  query: string
  layer?: LocalKnowledgeLayerV1 | 'all'
  projectId?: string
  packId?: string
  authorityTier?: StandardAuthorityTierV1
  limit?: number
  /** Optional external query vector (e.g., from ONNX or OpenAI-compatible provider). */
  queryVector?: Float32Array
  vectorProviderId?: EmbeddingProviderKindV1
  vectorModelId?: string
  /** Disable semantic vector fusion (FTS5 BM25 only). */
  ftsOnly?: boolean
}

export interface UpsertOrgPackInput {
  packId: string
  name: string
  version: string
  organization?: string
  description?: string
  defaultAuthorityTier: StandardAuthorityTierV1
  regionTag?: string
  enabled?: boolean
  archiveSha256: string
  sourcePath: string
  nowIso?: string
}

export interface ChunkVectorWriteInput {
  chunkId: string
  docId: string
  providerId: EmbeddingProviderKindV1
  modelId: string
  vector: Float32Array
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
  pack_id: string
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

interface OrgPackRow {
  pack_id: string
  name: string
  version: string
  organization: string
  description: string
  default_authority_tier: StandardAuthorityTierV1
  region_tag: string | null
  enabled: number
  archive_sha256: string
  source_path: string
  doc_count: number
  chunk_count: number
  installed_at: string
  updated_at: string
}

interface VectorCandidateRow extends DocRow {
  chunk_id: string
  page_number: number | null
  heading_path_json: string
  content: string
  dims: number
  vector_blob: Buffer
}

function rowToOrgPack(row: OrgPackRow): OrgKnowledgePackRecordV1 {
  return {
    packId: row.pack_id,
    name: row.name,
    version: row.version,
    organization: row.organization,
    description: row.description,
    defaultAuthorityTier: row.default_authority_tier,
    ...(row.region_tag ? { regionTag: row.region_tag } : {}),
    enabled: row.enabled === 1,
    archiveSha256: row.archive_sha256,
    sourcePath: row.source_path,
    docCount: row.doc_count,
    chunkCount: row.chunk_count,
    installedAt: row.installed_at,
    updatedAt: row.updated_at
  }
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
    ...(row.pack_id ? { packId: row.pack_id } : {}),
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

function normalizePackId(layer: LocalKnowledgeLayerV1, packId?: string | null): string {
  if (layer !== 'org_pack') return ''
  return packId?.trim() ?? ''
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
    const existingDocsTable = this.db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'kb_documents'")
      .get() as { sql?: string } | undefined

    if (existingDocsTable?.sql && (!existingDocsTable.sql.includes('org_pack') || !existingDocsTable.sql.includes('pack_id'))) {
      // Lossless in-place migration from v0.7.4 schema to v0.7.5+ (org_pack + pack_id)
      this.db.pragma('foreign_keys = OFF')
      const migrateDocs = this.db.transaction(() => {
        this.db.exec(`
          CREATE TABLE kb_documents_v2 (
            id TEXT PRIMARY KEY,
            sha256 TEXT NOT NULL,
            layer TEXT NOT NULL CHECK(layer IN ('local_personal', 'local_project', 'org_pack')),
            project_scope TEXT NOT NULL DEFAULT '',
            pack_id TEXT NOT NULL DEFAULT '',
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
            UNIQUE(sha256, layer, project_scope, pack_id)
          );
          INSERT INTO kb_documents_v2 (
            id, sha256, layer, project_scope, pack_id, title, source_path, format,
            authority_tier, standard_code, region_tag, page_count, chunk_count,
            file_size, indexed_at, updated_at, warnings_json
          )
          SELECT
            id, sha256, layer, project_scope, '', title, source_path, format,
            authority_tier, standard_code, region_tag, page_count, chunk_count,
            file_size, indexed_at, updated_at, warnings_json
          FROM kb_documents;
          DROP TABLE kb_documents;
          ALTER TABLE kb_documents_v2 RENAME TO kb_documents;
        `)
      })
      migrateDocs()
      this.db.pragma('foreign_keys = ON')
    }

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS kb_documents (
        id TEXT PRIMARY KEY,
        sha256 TEXT NOT NULL,
        layer TEXT NOT NULL CHECK(layer IN ('local_personal', 'local_project', 'org_pack')),
        project_scope TEXT NOT NULL DEFAULT '',
        pack_id TEXT NOT NULL DEFAULT '',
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
        UNIQUE(sha256, layer, project_scope, pack_id)
      );

      CREATE INDEX IF NOT EXISTS idx_kb_documents_layer_project
        ON kb_documents(layer, project_scope, updated_at DESC);

      CREATE INDEX IF NOT EXISTS idx_kb_documents_pack
        ON kb_documents(pack_id, updated_at DESC);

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

      CREATE TABLE IF NOT EXISTS kb_chunk_vectors (
        chunk_id TEXT NOT NULL REFERENCES kb_chunks(id) ON DELETE CASCADE,
        doc_id TEXT NOT NULL REFERENCES kb_documents(id) ON DELETE CASCADE,
        provider_id TEXT NOT NULL,
        model_id TEXT NOT NULL,
        dims INTEGER NOT NULL,
        norm REAL NOT NULL DEFAULT 1.0,
        vector_blob BLOB NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (chunk_id, provider_id, model_id)
      );

      CREATE INDEX IF NOT EXISTS idx_kb_chunk_vectors_provider
        ON kb_chunk_vectors(provider_id, model_id, doc_id);

      CREATE TABLE IF NOT EXISTS kb_org_packs (
        pack_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        version TEXT NOT NULL,
        organization TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        default_authority_tier TEXT NOT NULL DEFAULT 'internal'
          CHECK(default_authority_tier IN ('district', 'municipal', 'provincial', 'national', 'internal')),
        region_tag TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        archive_sha256 TEXT NOT NULL,
        source_path TEXT NOT NULL DEFAULT '',
        doc_count INTEGER NOT NULL DEFAULT 0,
        chunk_count INTEGER NOT NULL DEFAULT 0,
        installed_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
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

  private upsertDocAndChunksInsideTx(
    input: UpsertLocalDocInput,
    chunks: readonly UpsertLocalChunkInput[]
  ): { doc: LocalKnowledgeDocV1; deduplicated: boolean } {
    const now = input.nowIso ?? new Date().toISOString()
    const projectScope = normalizeProjectScope(input.layer, input.projectId)
    const packId = normalizePackId(input.layer, input.packId)

    const existing = this.db
      .prepare('SELECT id, indexed_at FROM kb_documents WHERE sha256 = ? AND layer = ? AND project_scope = ? AND pack_id = ?')
      .get(input.sha256, input.layer, projectScope, packId) as { id: string; indexed_at: string } | undefined

    const docId = existing?.id ?? input.id ?? `lkd_${createHash('sha256').update(`${input.sha256}:${input.layer}:${projectScope}:${packId}:${randomUUID()}`).digest('hex').slice(0, 16)}`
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
            id, sha256, layer, project_scope, pack_id, title, source_path, format,
            authority_tier, standard_code, region_tag, page_count, chunk_count,
            file_size, indexed_at, updated_at, warnings_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          docId,
          input.sha256,
          input.layer,
          projectScope,
          packId,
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
    const insertVector = this.db.prepare(`
      INSERT OR REPLACE INTO kb_chunk_vectors (chunk_id, doc_id, provider_id, model_id, dims, norm, vector_blob, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `)

    const titleContext = `${input.title} ${input.standardCode ?? ''} ${input.regionTag ?? ''}`.trim()
    const titleTokens = tokenizeForCjkFts(titleContext)
    for (const chunk of chunks) {
      const chunkId = `${docId}#${chunk.chunkIndex}`
      const headingPath = chunk.headingPath ?? []
      const headingText = headingPath.join(' ')
      const headingTokens = tokenizeForCjkFts(headingText)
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
      const vec = computeBuiltinSemanticEmbedding(`${titleContext} ${headingText} ${chunk.content}`)
      insertVector.run(
        chunkId,
        docId,
        BUILTIN_SEMANTIC_PROVIDER_ID,
        BUILTIN_SEMANTIC_MODEL_ID,
        vec.length,
        1.0,
        serializeFloat32Vector(vec),
        now
      )
    }

    const saved = this.db.prepare('SELECT * FROM kb_documents WHERE id = ?').get(docId) as DocRow
    return {
      doc: rowToDoc(saved),
      deduplicated: Boolean(existing)
    }
  }

  upsertDocument(
    input: UpsertLocalDocInput,
    chunks: readonly UpsertLocalChunkInput[]
  ): { doc: LocalKnowledgeDocV1; deduplicated: boolean } {
    const run = this.db.transaction(() => this.upsertDocAndChunksInsideTx(input, chunks))
    return run()
  }

  /**
   * Atomically installs or hot-swaps an organization `.rwkb` standard pack.
   * Replaces ONLY documents owned by `meta.packId` while preserving all
   * personal docs, project docs, and other organization packs.
   */
  replaceOrgPack(
    meta: UpsertOrgPackInput,
    documents: ReadonlyArray<{ doc: UpsertLocalDocInput; chunks: readonly UpsertLocalChunkInput[] }>
  ): { pack: OrgKnowledgePackRecordV1; docs: LocalKnowledgeDocV1[]; replaced: boolean; orphanedSha256s: string[] } {
    const now = meta.nowIso ?? new Date().toISOString()
    const run = this.db.transaction(() => {
      const existingPack = this.db
        .prepare('SELECT installed_at, enabled FROM kb_org_packs WHERE pack_id = ?')
        .get(meta.packId) as { installed_at: string; enabled: number } | undefined

      const oldDocs = this.db
        .prepare("SELECT id, sha256 FROM kb_documents WHERE layer = 'org_pack' AND pack_id = ?")
        .all(meta.packId) as Array<{ id: string; sha256: string }>

      for (const oldDoc of oldDocs) {
        this.db.prepare('DELETE FROM kb_chunks_fts WHERE doc_id = ?').run(oldDoc.id)
        this.db.prepare('DELETE FROM kb_documents WHERE id = ?').run(oldDoc.id)
      }

      const savedDocs: LocalKnowledgeDocV1[] = []
      let totalChunks = 0
      for (const entry of documents) {
        const res = this.upsertDocAndChunksInsideTx(
          {
            ...entry.doc,
            layer: 'org_pack',
            projectId: undefined,
            packId: meta.packId,
            nowIso: now
          },
          entry.chunks
        )
        savedDocs.push(res.doc)
        totalChunks += entry.chunks.length
      }

      const enabled = meta.enabled !== undefined ? (meta.enabled ? 1 : 0) : (existingPack ? existingPack.enabled : 1)
      const installedAt = existingPack?.installed_at ?? now

      this.db
        .prepare(`
          INSERT INTO kb_org_packs (
            pack_id, name, version, organization, description, default_authority_tier,
            region_tag, enabled, archive_sha256, source_path, doc_count, chunk_count,
            installed_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(pack_id) DO UPDATE SET
            name = excluded.name,
            version = excluded.version,
            organization = excluded.organization,
            description = excluded.description,
            default_authority_tier = excluded.default_authority_tier,
            region_tag = excluded.region_tag,
            enabled = excluded.enabled,
            archive_sha256 = excluded.archive_sha256,
            source_path = excluded.source_path,
            doc_count = excluded.doc_count,
            chunk_count = excluded.chunk_count,
            updated_at = excluded.updated_at
        `)
        .run(
          meta.packId,
          meta.name.trim(),
          meta.version.trim(),
          (meta.organization ?? '').trim(),
          (meta.description ?? '').trim(),
          meta.defaultAuthorityTier,
          meta.regionTag?.trim() || null,
          enabled,
          meta.archiveSha256,
          meta.sourcePath,
          savedDocs.length,
          totalChunks,
          installedAt,
          now
        )

      const orphanedSha256s: string[] = []
      const seenOld = new Set<string>()
      for (const oldDoc of oldDocs) {
        if (seenOld.has(oldDoc.sha256)) continue
        seenOld.add(oldDoc.sha256)
        const ref = this.db
          .prepare('SELECT COUNT(*) as cnt FROM kb_documents WHERE sha256 = ?')
          .get(oldDoc.sha256) as { cnt: number }
        if (ref.cnt === 0) {
          this.db.prepare('DELETE FROM kb_page_cache WHERE doc_sha256 = ?').run(oldDoc.sha256)
          orphanedSha256s.push(oldDoc.sha256)
        }
      }

      const savedPack = this.db
        .prepare('SELECT * FROM kb_org_packs WHERE pack_id = ?')
        .get(meta.packId) as OrgPackRow
      return {
        pack: rowToOrgPack(savedPack),
        docs: savedDocs,
        replaced: Boolean(existingPack),
        orphanedSha256s
      }
    })
    return run()
  }

  listOrgPacks(): OrgKnowledgePackRecordV1[] {
    const rows = this.db
      .prepare('SELECT * FROM kb_org_packs ORDER BY updated_at DESC, name ASC')
      .all() as OrgPackRow[]
    return rows.map(rowToOrgPack)
  }

  getOrgPack(packId: string): OrgKnowledgePackRecordV1 | null {
    const row = this.db
      .prepare('SELECT * FROM kb_org_packs WHERE pack_id = ?')
      .get(packId) as OrgPackRow | undefined
    return row ? rowToOrgPack(row) : null
  }

  setOrgPackEnabled(packId: string, enabled: boolean): OrgKnowledgePackRecordV1 | null {
    const existing = this.getOrgPack(packId)
    if (!existing) return null
    const now = new Date().toISOString()
    this.db
      .prepare('UPDATE kb_org_packs SET enabled = ?, updated_at = ? WHERE pack_id = ?')
      .run(enabled ? 1 : 0, now, packId)
    return this.getOrgPack(packId)
  }

  deleteOrgPack(packId: string): { deleted: boolean; orphanedSha256s: string[] } {
    const existing = this.getOrgPack(packId)
    if (!existing) return { deleted: false, orphanedSha256s: [] }
    const tx = this.db.transaction(() => {
      const docs = this.db
        .prepare("SELECT id, sha256 FROM kb_documents WHERE layer = 'org_pack' AND pack_id = ?")
        .all(packId) as Array<{ id: string; sha256: string }>
      for (const d of docs) {
        this.db.prepare('DELETE FROM kb_chunks_fts WHERE doc_id = ?').run(d.id)
        this.db.prepare('DELETE FROM kb_documents WHERE id = ?').run(d.id)
      }
      this.db.prepare('DELETE FROM kb_org_packs WHERE pack_id = ?').run(packId)

      const orphanedSha256s: string[] = []
      const seen = new Set<string>()
      for (const d of docs) {
        if (seen.has(d.sha256)) continue
        seen.add(d.sha256)
        const ref = this.db
          .prepare('SELECT COUNT(*) as cnt FROM kb_documents WHERE sha256 = ?')
          .get(d.sha256) as { cnt: number }
        if (ref.cnt === 0) {
          this.db.prepare('DELETE FROM kb_page_cache WHERE doc_sha256 = ?').run(d.sha256)
          orphanedSha256s.push(d.sha256)
        }
      }
      return orphanedSha256s
    })
    return { deleted: true, orphanedSha256s: tx() }
  }

  upsertChunkVectors(entries: readonly ChunkVectorWriteInput[]): number {
    if (entries.length === 0) return 0
    const now = new Date().toISOString()
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO kb_chunk_vectors (chunk_id, doc_id, provider_id, model_id, dims, norm, vector_blob, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `)
    const tx = this.db.transaction(() => {
      for (const item of entries) {
        stmt.run(
          item.chunkId,
          item.docId,
          item.providerId,
          item.modelId,
          item.vector.length,
          1.0,
          serializeFloat32Vector(item.vector),
          now
        )
      }
    })
    tx()
    return entries.length
  }

  /**
   * Ensures every stored chunk has an up-to-date built-in semantic vector
   * (transparently backfilling databases migrated from v0.7.4).
   */
  ensureBuiltinVectorsIndexed(): number {
    const missing = this.db
      .prepare(`
        SELECT c.id AS chunk_id, c.doc_id, c.heading_path_json, c.content,
               d.title, d.standard_code, d.region_tag
        FROM kb_chunks c
        JOIN kb_documents d ON d.id = c.doc_id
        LEFT JOIN kb_chunk_vectors v
          ON v.chunk_id = c.id AND v.provider_id = ? AND v.model_id = ?
        WHERE v.chunk_id IS NULL
      `)
      .all(BUILTIN_SEMANTIC_PROVIDER_ID, BUILTIN_SEMANTIC_MODEL_ID) as Array<{
        chunk_id: string
        doc_id: string
        heading_path_json: string
        content: string
        title: string
        standard_code: string | null
        region_tag: string | null
      }>

    if (missing.length === 0) return 0
    const writes: ChunkVectorWriteInput[] = missing.map((row) => {
      let headingText = ''
      try {
        const arr = JSON.parse(row.heading_path_json)
        if (Array.isArray(arr)) headingText = arr.join(' ')
      } catch { /* ignore */ }
      const fullText = `${row.title} ${row.standard_code ?? ''} ${row.region_tag ?? ''} ${headingText} ${row.content}`
      return {
        chunkId: row.chunk_id,
        docId: row.doc_id,
        providerId: BUILTIN_SEMANTIC_PROVIDER_ID,
        modelId: BUILTIN_SEMANTIC_MODEL_ID,
        vector: computeBuiltinSemanticEmbedding(fullText)
      }
    })
    return this.upsertChunkVectors(writes)
  }

  getEmbeddingStatus(
    providerId: EmbeddingProviderKindV1 = BUILTIN_SEMANTIC_PROVIDER_ID,
    modelId: string = BUILTIN_SEMANTIC_MODEL_ID,
    dims: number = BUILTIN_SEMANTIC_DIMS
  ): EmbeddingStatusV1 {
    const total = this.db.prepare('SELECT COUNT(*) as cnt FROM kb_chunks').get() as { cnt: number }
    const indexed = this.db
      .prepare('SELECT COUNT(*) as cnt FROM kb_chunk_vectors WHERE provider_id = ? AND model_id = ?')
      .get(providerId, modelId) as { cnt: number }
    return {
      activeProvider: providerId,
      activeModel: modelId,
      dims,
      rrfK: HYBRID_RRF_K,
      indexedChunks: indexed.cnt,
      totalChunks: total.cnt,
      offlineReady: providerId !== 'openai_compatible'
    }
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
      clauses.push("d.layer = 'local_personal'")
    } else if (layer === 'local_project') {
      clauses.push("d.layer = 'local_project'")
      if (filter.projectId?.trim()) {
        clauses.push('d.project_scope = ?')
        params.push(filter.projectId.trim())
      }
    } else if (layer === 'org_pack') {
      clauses.push("d.layer = 'org_pack'")
      if (filter.packId?.trim()) {
        clauses.push('d.pack_id = ?')
        params.push(filter.packId.trim())
      }
    } else if (filter.projectId?.trim()) {
      if (filter.includePersonalWithProject !== false) {
        clauses.push("(d.layer = 'local_personal' OR d.layer = 'org_pack' OR (d.layer = 'local_project' AND d.project_scope = ?))")
        params.push(filter.projectId.trim())
      } else {
        clauses.push("(d.layer = 'local_project' AND d.project_scope = ?)")
        params.push(filter.projectId.trim())
      }
    }

    if (!filter.includeDisabledOrgPacks) {
      clauses.push("(d.layer != 'org_pack' OR COALESCE(p.enabled, 1) = 1)")
    }

    if (filter.authorityTier) {
      clauses.push('d.authority_tier = ?')
      params.push(filter.authorityTier)
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.db
      .prepare(`
        SELECT d.*
        FROM kb_documents d
        LEFT JOIN kb_org_packs p ON d.layer = 'org_pack' AND p.pack_id = d.pack_id
        ${where}
        ORDER BY d.updated_at DESC, d.title ASC
      `)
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
    const trimmed = input.query.trim()
    if (!trimmed) return []

    const limit = Math.max(1, Math.min(30, input.limit ?? 8))
    const filterClauses: string[] = ["(d.layer != 'org_pack' OR COALESCE(p.enabled, 1) = 1)"]
    const filterParams: unknown[] = []

    const layer = input.layer ?? 'all'
    if (layer === 'local_personal') {
      filterClauses.push("d.layer = 'local_personal'")
    } else if (layer === 'local_project') {
      filterClauses.push("d.layer = 'local_project'")
      if (input.projectId?.trim()) {
        filterClauses.push('d.project_scope = ?')
        filterParams.push(input.projectId.trim())
      }
    } else if (layer === 'org_pack') {
      filterClauses.push("d.layer = 'org_pack'")
      if (input.packId?.trim()) {
        filterClauses.push('d.pack_id = ?')
        filterParams.push(input.packId.trim())
      }
    } else if (input.projectId?.trim()) {
      filterClauses.push("(d.layer = 'local_personal' OR d.layer = 'org_pack' OR (d.layer = 'local_project' AND d.project_scope = ?))")
      filterParams.push(input.projectId.trim())
    }

    if (input.authorityTier) {
      filterClauses.push('d.authority_tier = ?')
      filterParams.push(input.authorityTier)
    }

    const fetchLimit = Math.min(60, limit * 4)
    const rowByChunkId = new Map<string, Omit<SearchRow, 'bm25_rank'>>()

    // 1. FTS5 BM25 keyword candidate retrieval
    const ftsRanked: Array<{ id: string; rank: number; bm25: number }> = []
    const matchExpr = buildFtsMatchQuery(trimmed)
    if (matchExpr) {
      const ftsClauses = ['kb_chunks_fts MATCH ?', ...filterClauses]
      const runQuery = (expr: string): SearchRow[] => {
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
            LEFT JOIN kb_org_packs p ON d.layer = 'org_pack' AND p.pack_id = d.pack_id
            WHERE ${ftsClauses.join(' AND ')}
            ORDER BY bm25_rank ASC
            LIMIT ?
          `)
          .all(expr, ...filterParams, fetchLimit) as SearchRow[]
      }

      let rows = runQuery(matchExpr)
      if (rows.length === 0 && matchExpr.includes(' AND ')) {
        rows = runQuery(matchExpr.replaceAll(' AND ', ' OR '))
      }
      rows.forEach((row, idx) => {
        ftsRanked.push({ id: row.chunk_id, rank: idx + 1, bm25: row.bm25_rank })
        rowByChunkId.set(row.chunk_id, row)
      })
    }

    // 2. Semantic vector cosine retrieval (offline built-in or external ONNX/OpenAI vector)
    const vectorRanked: Array<{ id: string; rank: number; cosine: number }> = []
    const cosineByChunkId = new Map<string, number>()

    if (!input.ftsOnly) {
      const providerId = input.vectorProviderId ?? BUILTIN_SEMANTIC_PROVIDER_ID
      const modelId = input.vectorModelId ?? BUILTIN_SEMANTIC_MODEL_ID
      if (providerId === BUILTIN_SEMANTIC_PROVIDER_ID && modelId === BUILTIN_SEMANTIC_MODEL_ID) {
        this.ensureBuiltinVectorsIndexed()
      }
      const queryVector = input.queryVector ?? computeBuiltinSemanticEmbedding(trimmed)
      const vecClauses = ['v.provider_id = ?', 'v.model_id = ?', ...filterClauses]
      const vecRows = this.db
        .prepare(`
          SELECT
            d.*,
            c.id AS chunk_id,
            c.page_number,
            c.heading_path_json,
            c.content,
            v.dims,
            v.vector_blob
          FROM kb_chunk_vectors v
          JOIN kb_chunks c ON c.id = v.chunk_id
          JOIN kb_documents d ON d.id = c.doc_id
          LEFT JOIN kb_org_packs p ON d.layer = 'org_pack' AND p.pack_id = d.pack_id
          WHERE ${vecClauses.join(' AND ')}
        `)
        .all(providerId, modelId, ...filterParams) as VectorCandidateRow[]

      const scored: Array<{ row: VectorCandidateRow; cosine: number }> = []
      const minCosineThreshold = input.queryVector ? 0.22 : 0.33
      for (const row of vecRows) {
        const chunkVec = deserializeFloat32Vector(row.vector_blob, row.dims)
        const cos = cosineSimilarityNormalized(queryVector, chunkVec)
        if (cos >= minCosineThreshold) {
          scored.push({ row, cosine: cos })
        }
      }
      scored.sort((a, b) => b.cosine - a.cosine)
      scored.slice(0, fetchLimit).forEach((entry, idx) => {
        vectorRanked.push({ id: entry.row.chunk_id, rank: idx + 1, cosine: entry.cosine })
        cosineByChunkId.set(entry.row.chunk_id, entry.cosine)
        if (!rowByChunkId.has(entry.row.chunk_id)) {
          rowByChunkId.set(entry.row.chunk_id, entry.row)
        }
      })
    }

    if (ftsRanked.length === 0 && vectorRanked.length === 0) return []

    // 3. Reciprocal Rank Fusion (RRF, k = 60) + authority & layer precedence weighting
    const fused = fuseReciprocalRank(ftsRanked, vectorRanked, HYBRID_RRF_K)
    const hits: LocalKnowledgeSearchHitV1[] = []

    for (const entry of fused) {
      const row = rowByChunkId.get(entry.id)
      if (!row) continue
      const authorityRank = AUTHORITY_TIER_RANK[row.authority_tier]
      const authorityBoost = 1 + (5 - authorityRank) * 0.05
      const layerBoost = row.layer === 'local_project' ? 1.08 : row.layer === 'org_pack' ? 1.04 : 1.0
      // Scale RRF (~0.015–0.033) to readable positive score (~1.5–4.0+)
      const score = Number((entry.rrfScore * 100 * authorityBoost * layerBoost).toFixed(4))

      let headingPath: string[] = []
      try {
        const parsed = JSON.parse(row.heading_path_json)
        if (Array.isArray(parsed)) headingPath = parsed.filter((item): item is string => typeof item === 'string')
      } catch { /* ignore */ }

      const cos = cosineByChunkId.get(entry.id)
      hits.push({
        docId: row.id,
        chunkId: row.chunk_id,
        docTitle: row.title,
        sourcePath: row.source_path,
        format: row.format,
        layer: row.layer,
        ...(row.project_scope ? { projectId: row.project_scope } : {}),
        ...(row.pack_id ? { packId: row.pack_id } : {}),
        authorityTier: row.authority_tier,
        authorityRank,
        ...(row.standard_code ? { standardCode: row.standard_code } : {}),
        ...(row.region_tag ? { regionTag: row.region_tag } : {}),
        ...(row.page_number !== null ? { pageNumber: row.page_number } : {}),
        headingPath,
        snippet: buildSnippet(row.content, trimmed),
        score,
        retrievalMode: entry.retrievalMode,
        ...(entry.ftsRank !== undefined ? { ftsRank: entry.ftsRank } : {}),
        ...(entry.vectorRank !== undefined ? { vectorRank: entry.vectorRank } : {}),
        ...(cos !== undefined ? { cosineSimilarity: Number(cos.toFixed(4)) } : {}),
        pageImageAvailable: row.format === 'pdf' && row.page_number !== null
      })
    }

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

    const orgPack = this.db
      .prepare(`
        SELECT COUNT(*) as docs, COALESCE(SUM(d.chunk_count), 0) as chunks, COALESCE(SUM(d.page_count), 0) as pages
        FROM kb_documents d
        LEFT JOIN kb_org_packs p ON p.pack_id = d.pack_id
        WHERE d.layer = 'org_pack' AND COALESCE(p.enabled, 1) = 1
      `)
      .get() as { docs: number; chunks: number; pages: number }

    const packCount = this.db
      .prepare('SELECT COUNT(*) as cnt FROM kb_org_packs')
      .get() as { cnt: number }

    const vecCount = this.db
      .prepare('SELECT COUNT(DISTINCT chunk_id) as cnt FROM kb_chunk_vectors')
      .get() as { cnt: number }

    return {
      totalDocs: personal.docs + project.docs + orgPack.docs,
      personalDocs: personal.docs,
      projectDocs: project.docs,
      orgPackDocs: orgPack.docs,
      orgPackCount: packCount.cnt,
      totalChunks: personal.chunks + project.chunks + orgPack.chunks,
      vectorIndexedChunks: vecCount.cnt,
      totalPages: personal.pages + project.pages + orgPack.pages
    }
  }
}
