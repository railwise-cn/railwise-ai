export type LocalKnowledgeFormat = 'pdf' | 'md' | 'txt' | 'docx'
export type LocalKnowledgeLayer = 'local_personal' | 'local_project' | 'org_pack'
export type StandardAuthorityTier = 'district' | 'municipal' | 'provincial' | 'national' | 'internal'

export interface LocalKnowledgeDoc {
  id: string
  sha256: string
  layer: LocalKnowledgeLayer
  projectId?: string
  packId?: string
  title: string
  sourcePath: string
  format: LocalKnowledgeFormat
  authorityTier: StandardAuthorityTier
  standardCode?: string
  regionTag?: string
  pageCount: number
  chunkCount: number
  fileSize: number
  indexedAt: string
  updatedAt: string
  warnings: string[]
}

export interface LocalKnowledgeChunk {
  id: string
  docId: string
  chunkIndex: number
  pageNumber?: number
  headingPath: string[]
  content: string
  charOffset: number
}

export interface LocalKnowledgeSearchHit {
  docId: string
  chunkId: string
  docTitle: string
  sourcePath: string
  format: LocalKnowledgeFormat
  layer: LocalKnowledgeLayer
  projectId?: string
  packId?: string
  authorityTier: StandardAuthorityTier
  authorityRank: number
  standardCode?: string
  regionTag?: string
  pageNumber?: number
  headingPath: string[]
  snippet: string
  score: number
  retrievalMode?: 'hybrid_rrf' | 'fts_only' | 'vector_only'
  ftsRank?: number
  vectorRank?: number
  cosineSimilarity?: number
  pageImageAvailable: boolean
}

export interface LocalKnowledgeStats {
  totalDocs: number
  personalDocs: number
  projectDocs: number
  orgPackDocs?: number
  orgPackCount?: number
  totalChunks: number
  vectorIndexedChunks?: number
  totalPages: number
}

export interface OrgKnowledgePackRecord {
  packId: string
  name: string
  version: string
  organization: string
  description: string
  defaultAuthorityTier: StandardAuthorityTier
  regionTag?: string
  enabled: boolean
  archiveSha256: string
  sourcePath: string
  docCount: number
  chunkCount: number
  installedAt: string
  updatedAt: string
}

export interface OrgKnowledgePackListResult {
  packs: OrgKnowledgePackRecord[]
  stats: LocalKnowledgeStats
}

export interface OrgKnowledgePackImportResult {
  cancelled?: boolean
  pack?: OrgKnowledgePackRecord
  docs: LocalKnowledgeDoc[]
  replaced?: boolean
  errors: LocalKnowledgeImportError[]
  stats: LocalKnowledgeStats
}

export interface OrgKnowledgePackExportResult {
  ok: boolean
  outputPath?: string
  packId: string
  docCount: number
  sha256?: string
  error?: string
}

export interface LocalKnowledgeEmbeddingStatus {
  activeProvider: 'local_cjk_semantic' | 'onnx_local' | 'openai_compatible'
  activeModel: string
  dims: number
  rrfK: number
  indexedChunks: number
  totalChunks: number
  offlineReady: boolean
}

export interface LocalKnowledgeListResult {
  docs: LocalKnowledgeDoc[]
  stats: LocalKnowledgeStats
}

export interface LocalKnowledgeImportError {
  path: string
  reason: string
}

export interface LocalKnowledgeImportResult {
  cancelled?: boolean
  imported: LocalKnowledgeDoc[]
  deduplicated: LocalKnowledgeDoc[]
  skipped: string[]
  errors: LocalKnowledgeImportError[]
  stats: LocalKnowledgeStats
}

export interface LocalKnowledgeAuthorityResolvedItem {
  id: string
  title: string
  standardCode?: string
  authorityTier: StandardAuthorityTier
  authorityRank: number
  regionTag?: string
  status: 'active' | 'superseded'
  sourceLayer: 'local_personal' | 'local_project' | 'org_pack' | 'public_kb'
  numericLimit?: number
  unit?: string
  summary?: string
  regionMatch: 'matched' | 'national' | 'unspecified' | 'mismatched'
  selected: boolean
  reason: string
}

export interface LocalKnowledgeAuthorityResolution {
  projectRegion?: string
  winning: LocalKnowledgeAuthorityResolvedItem | null
  ranked: LocalKnowledgeAuthorityResolvedItem[]
  hasConflict: boolean
  explanation: string
}

export interface LocalKnowledgeSearchResult {
  query: string
  hits: LocalKnowledgeSearchHit[]
  authorityResolution?: LocalKnowledgeAuthorityResolution
}

export interface LocalKnowledgeDocChunksResult {
  doc: LocalKnowledgeDoc | null
  chunks: LocalKnowledgeChunk[]
}

export interface LocalKnowledgePageImageResult {
  ok: boolean
  docId: string
  pageNumber: number
  pageCount: number
  width?: number
  height?: number
  scale?: number
  cached?: boolean
  dataUrl?: string
  error?: string
}

export const AUTHORITY_TIER_LABEL_ZH: Readonly<Record<StandardAuthorityTier, string>> = {
  district: '区县细则',
  municipal: '市级规程',
  provincial: '省级地标',
  national: '国标/行标',
  internal: '单位内部'
}
