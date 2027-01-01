import { z } from 'zod'

export const KnowledgeSourceLayerV1 = z.enum([
  'local_personal',
  'local_project',
  'org_pack',
  'public_kb'
])
export type KnowledgeSourceLayerV1 = z.infer<typeof KnowledgeSourceLayerV1>

export const StandardAuthorityTierV1 = z.enum([
  'district',
  'municipal',
  'provincial',
  'national',
  'internal'
])
export type StandardAuthorityTierV1 = z.infer<typeof StandardAuthorityTierV1>

export const PublicKbReviewStatusV1 = z.enum([
  'reviewed',
  'unreviewed',
  'rejected',
  'unknown'
])
export type PublicKbReviewStatusV1 = z.infer<typeof PublicKbReviewStatusV1>

export const PublicKbSourceRefV1 = z.object({
  title: z.string(),
  type: z.string().optional(),
  sourceStatus: z.string().optional(),
  applicability: z.string().optional()
})
export type PublicKbSourceRefV1 = z.infer<typeof PublicKbSourceRefV1>

export const PublicKbSearchItemV1 = z.object({
  layer: z.literal('public_kb'),
  slug: z.string(),
  title: z.string(),
  url: z.string().url(),
  description: z.string().optional(),
  snippet: z.string(),
  category: z.string().optional(),
  docType: z.string().optional(),
  scope: z.string().optional(),
  headingPath: z.array(z.string()).default([]),
  reviewStatus: PublicKbReviewStatusV1,
  evidenceEligible: z.boolean(),
  agentCallable: z.boolean(),
  standardStatus: z.string().optional(),
  sourceLabel: z.string().optional(),
  sources: z.array(PublicKbSourceRefV1).default([]),
  score: z.number(),
  rawScore: z.number().optional()
})
export type PublicKbSearchItemV1 = z.infer<typeof PublicKbSearchItemV1>

export const PublicKbSearchResponseV1 = z.object({
  source: z.enum(['api', 'static-fallback', 'stale-cache', 'unavailable']),
  query: z.string(),
  domain: z.enum(['engineering', 'all']),
  onlyReviewed: z.boolean(),
  baseUrl: z.string().url(),
  indexVersion: z.string().optional(),
  releaseId: z.string().optional(),
  durationMs: z.number().optional(),
  filteredOutNoise: z.number().int().nonnegative().default(0),
  total: z.number().int().nonnegative(),
  results: z.array(PublicKbSearchItemV1)
})
export type PublicKbSearchResponseV1 = z.infer<typeof PublicKbSearchResponseV1>

export const PublicKbCatalogCategoryV1 = z.object({
  name: z.string(),
  count: z.number().int().nonnegative()
})
export type PublicKbCatalogCategoryV1 = z.infer<typeof PublicKbCatalogCategoryV1>

export const PublicKbCatalogItemV1 = z.object({
  layer: z.literal('public_kb'),
  slug: z.string(),
  title: z.string(),
  url: z.string().url(),
  description: z.string().default(''),
  category: z.string().default('综合资料'),
  docType: z.string().optional(),
  reviewStatus: PublicKbReviewStatusV1,
  evidenceEligible: z.boolean().default(false),
  agentCallable: z.boolean().default(false),
  sectionCount: z.number().int().nonnegative().optional(),
  sourceLabel: z.string().optional()
})
export type PublicKbCatalogItemV1 = z.infer<typeof PublicKbCatalogItemV1>

export const PublicKbCatalogResponseV1 = z.object({
  source: z.enum(['catalog', 'stale-cache', 'unavailable']),
  baseUrl: z.string().url(),
  domain: z.enum(['engineering', 'all']),
  category: z.string().optional(),
  onlyReviewed: z.boolean(),
  totalAllDocs: z.number().int().nonnegative(),
  totalEngineering: z.number().int().nonnegative(),
  filteredOutNoise: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  hasMore: z.boolean(),
  categories: z.array(PublicKbCatalogCategoryV1),
  items: z.array(PublicKbCatalogItemV1)
})
export type PublicKbCatalogResponseV1 = z.infer<typeof PublicKbCatalogResponseV1>

export const CitationCheckStatusV1 = z.enum([
  'verified_active',
  'verified_standard_clause_unindexed',
  'verified_public_kb',
  'superseded',
  'unverified_fabricated'
])
export type CitationCheckStatusV1 = z.infer<typeof CitationCheckStatusV1>

export const CitationCheckItemV1 = z.object({
  rawText: z.string(),
  kind: z.enum(['standard_code', 'book_title']),
  normalizedCode: z.string().optional(),
  title: z.string().optional(),
  section: z.string().optional(),
  status: CitationCheckStatusV1,
  canonicalCitation: z.string().optional(),
  replacementCode: z.string().optional(),
  replacementTitle: z.string().optional(),
  replacementSuggestion: z.string().optional(),
  publicUrl: z.string().url().optional(),
  publicTitle: z.string().optional(),
  reviewStatus: PublicKbReviewStatusV1.optional(),
  message: z.string()
})
export type CitationCheckItemV1 = z.infer<typeof CitationCheckItemV1>

export const CitationAuditReportV1 = z.object({
  schemaVersion: z.literal(1),
  catalogVersion: z.string(),
  checkedPublicKb: z.boolean(),
  total: z.number().int().nonnegative(),
  verifiedActive: z.number().int().nonnegative(),
  clauseUnindexed: z.number().int().nonnegative().default(0),
  verifiedPublicKb: z.number().int().nonnegative(),
  superseded: z.number().int().nonnegative(),
  unverifiedFabricated: z.number().int().nonnegative(),
  hasIssues: z.boolean(),
  items: z.array(CitationCheckItemV1)
})
export type CitationAuditReportV1 = z.infer<typeof CitationAuditReportV1>

export const LocalKnowledgeFormatV1 = z.enum(['pdf', 'md', 'txt', 'docx'])
export type LocalKnowledgeFormatV1 = z.infer<typeof LocalKnowledgeFormatV1>

export const LocalKnowledgeLayerV1 = z.enum(['local_personal', 'local_project', 'org_pack'])
export type LocalKnowledgeLayerV1 = z.infer<typeof LocalKnowledgeLayerV1>

export const LocalKnowledgeDocV1 = z.object({
  id: z.string().min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  layer: LocalKnowledgeLayerV1,
  projectId: z.string().optional(),
  packId: z.string().optional(),
  title: z.string().min(1),
  sourcePath: z.string().min(1),
  format: LocalKnowledgeFormatV1,
  authorityTier: StandardAuthorityTierV1,
  standardCode: z.string().optional(),
  regionTag: z.string().optional(),
  pageCount: z.number().int().nonnegative(),
  chunkCount: z.number().int().nonnegative(),
  fileSize: z.number().int().nonnegative(),
  indexedAt: z.string().min(1),
  updatedAt: z.string().min(1),
  warnings: z.array(z.string()).default([])
})
export type LocalKnowledgeDocV1 = z.infer<typeof LocalKnowledgeDocV1>

export const LocalKnowledgeChunkV1 = z.object({
  id: z.string().min(1),
  docId: z.string().min(1),
  chunkIndex: z.number().int().nonnegative(),
  pageNumber: z.number().int().positive().optional(),
  headingPath: z.array(z.string()).default([]),
  content: z.string(),
  charOffset: z.number().int().nonnegative()
})
export type LocalKnowledgeChunkV1 = z.infer<typeof LocalKnowledgeChunkV1>

export const LocalKnowledgeSearchHitV1 = z.object({
  docId: z.string().min(1),
  chunkId: z.string().min(1),
  docTitle: z.string().min(1),
  sourcePath: z.string().min(1),
  format: LocalKnowledgeFormatV1,
  layer: LocalKnowledgeLayerV1,
  projectId: z.string().optional(),
  packId: z.string().optional(),
  authorityTier: StandardAuthorityTierV1,
  authorityRank: z.number().int().min(1).max(5),
  standardCode: z.string().optional(),
  regionTag: z.string().optional(),
  pageNumber: z.number().int().positive().optional(),
  headingPath: z.array(z.string()).default([]),
  snippet: z.string(),
  score: z.number(),
  retrievalMode: z.enum(['hybrid_rrf', 'fts_only', 'vector_only']).optional(),
  ftsRank: z.number().int().positive().optional(),
  vectorRank: z.number().int().positive().optional(),
  cosineSimilarity: z.number().optional(),
  pageImageAvailable: z.boolean()
})
export type LocalKnowledgeSearchHitV1 = z.infer<typeof LocalKnowledgeSearchHitV1>

export const LocalKnowledgeStatsV1 = z.object({
  totalDocs: z.number().int().nonnegative(),
  personalDocs: z.number().int().nonnegative(),
  projectDocs: z.number().int().nonnegative(),
  orgPackDocs: z.number().int().nonnegative().default(0),
  orgPackCount: z.number().int().nonnegative().default(0),
  totalChunks: z.number().int().nonnegative(),
  vectorIndexedChunks: z.number().int().nonnegative().default(0),
  totalPages: z.number().int().nonnegative()
})
export type LocalKnowledgeStatsV1 = z.infer<typeof LocalKnowledgeStatsV1>

export const OrgKnowledgePackDocEntryV1 = z.object({
  path: z.string().trim().min(1).max(512),
  title: z.string().trim().min(1).max(256).optional(),
  authorityTier: StandardAuthorityTierV1.optional(),
  standardCode: z.string().trim().max(128).optional(),
  regionTag: z.string().trim().max(128).optional()
})
export type OrgKnowledgePackDocEntryV1 = z.infer<typeof OrgKnowledgePackDocEntryV1>

export const OrgKnowledgePackManifestV1 = z.object({
  schemaVersion: z.literal(1),
  packId: z.string().trim().min(2).max(128).regex(/^[a-z0-9][a-z0-9._-]*$/i),
  name: z.string().trim().min(1).max(200),
  version: z.string().trim().min(1).max(64),
  organization: z.string().trim().max(200).default(''),
  description: z.string().trim().max(1000).default(''),
  defaultAuthorityTier: StandardAuthorityTierV1.default('internal'),
  regionTag: z.string().trim().max(128).optional(),
  createdAt: z.string().trim().max(64).optional(),
  documents: z.array(OrgKnowledgePackDocEntryV1).min(1).max(500)
})
export type OrgKnowledgePackManifestV1 = z.infer<typeof OrgKnowledgePackManifestV1>

export const OrgKnowledgePackRecordV1 = z.object({
  packId: z.string().min(1),
  name: z.string().min(1),
  version: z.string().min(1),
  organization: z.string(),
  description: z.string(),
  defaultAuthorityTier: StandardAuthorityTierV1,
  regionTag: z.string().optional(),
  enabled: z.boolean(),
  archiveSha256: z.string().regex(/^[a-f0-9]{64}$/),
  sourcePath: z.string(),
  docCount: z.number().int().nonnegative(),
  chunkCount: z.number().int().nonnegative(),
  installedAt: z.string().min(1),
  updatedAt: z.string().min(1)
})
export type OrgKnowledgePackRecordV1 = z.infer<typeof OrgKnowledgePackRecordV1>

export const EmbeddingProviderKindV1 = z.enum([
  'local_cjk_semantic',
  'onnx_local',
  'openai_compatible'
])
export type EmbeddingProviderKindV1 = z.infer<typeof EmbeddingProviderKindV1>

export const EmbeddingStatusV1 = z.object({
  activeProvider: EmbeddingProviderKindV1,
  activeModel: z.string().min(1),
  dims: z.number().int().positive(),
  rrfK: z.number().int().positive(),
  indexedChunks: z.number().int().nonnegative(),
  totalChunks: z.number().int().nonnegative(),
  offlineReady: z.boolean()
})
export type EmbeddingStatusV1 = z.infer<typeof EmbeddingStatusV1>

export const AuthorityCandidateV1 = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  standardCode: z.string().optional(),
  authorityTier: StandardAuthorityTierV1,
  regionTag: z.string().optional(),
  status: z.enum(['active', 'superseded']).default('active'),
  sourceLayer: KnowledgeSourceLayerV1,
  numericLimit: z.number().optional(),
  unit: z.string().optional(),
  summary: z.string().optional()
})
export type AuthorityCandidateV1 = z.infer<typeof AuthorityCandidateV1>

export const AuthorityResolvedItemV1 = AuthorityCandidateV1.extend({
  authorityRank: z.number().int().min(1).max(5),
  regionMatch: z.enum(['matched', 'national', 'unspecified', 'mismatched']),
  selected: z.boolean(),
  reason: z.string()
})
export type AuthorityResolvedItemV1 = z.infer<typeof AuthorityResolvedItemV1>

export const AuthorityConflictResolutionV1 = z.object({
  projectRegion: z.string().optional(),
  winning: AuthorityResolvedItemV1.nullable(),
  ranked: z.array(AuthorityResolvedItemV1),
  hasConflict: z.boolean(),
  explanation: z.string()
})
export type AuthorityConflictResolutionV1 = z.infer<typeof AuthorityConflictResolutionV1>
