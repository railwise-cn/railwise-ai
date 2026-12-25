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
