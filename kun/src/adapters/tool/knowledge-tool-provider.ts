import { z } from 'zod'
import type { CapabilityToolProvider } from './capability-registry.js'
import { LocalToolHost } from './local-tool-host.js'
import {
  SURVEY_STANDARDS_CATALOG_VERSION,
  listSurveyStandards,
  querySurveyStandards
} from '../../engineering/survey-standards-catalog.js'
import {
  AuthorityCandidateV1,
  type AuthorityCandidateV1 as AuthorityCandidate
} from '../../contracts/knowledge-library.js'
import { fetchPublicKbDocument, searchPublicKb } from '../../knowledge/public-kb-adapter.js'
import { verifyCitationsInText } from '../../knowledge/citation-verifier.js'
import {
  AUTHORITY_TIER_LABELS_ZH,
  inferStandardAuthority,
  resolveStandardAuthority
} from '../../knowledge/authority-resolver.js'
import type { LocalKnowledgeStore } from '../../knowledge/knowledge-store.js'

const kbSearchSchema = z.object({
  query: z.string().trim().min(1).max(240),
  limit: z.number().int().min(1).max(20).optional(),
  scope: z.enum(['all', 'local', 'offline_standards', 'public_kb']).optional(),
  domain: z.enum(['engineering', 'all']).optional(),
  onlyReviewed: z.boolean().optional(),
  includeOfflineStandards: z.boolean().optional(),
  projectId: z.string().trim().max(512).optional(),
  projectRegion: z.string().trim().max(64).optional()
}).strict()

const kbReadDocSchema = z.object({
  slug: z.string().trim().min(1).max(240)
}).strict()

const kbReadLocalPageSchema = z.object({
  docId: z.string().trim().min(1).max(128),
  pageNumber: z.number().int().positive().optional(),
  limit: z.number().int().min(1).max(50).optional()
}).strict()

const kbResolveAuthoritySchema = z.object({
  candidates: z.array(AuthorityCandidateV1).min(1).max(30),
  projectRegion: z.string().trim().max(64).optional(),
  preferStricterLimit: z.boolean().optional()
}).strict()

const kbVerifyCitationsSchema = z.object({
  text: z.string().trim().min(1).max(40_000),
  checkPublicKb: z.boolean().optional()
}).strict()

export interface KnowledgeToolProviderOptions {
  getPublicKbBaseUrl?: () => string | undefined
  getLocalKnowledgeStore?: () => LocalKnowledgeStore | null
  fetchImpl?: typeof fetch
}

export function buildKnowledgeToolProviders(options: KnowledgeToolProviderOptions = {}): CapabilityToolProvider[] {
  const kbSearchTool = LocalToolHost.defineTool({
    name: 'kb_search',
    description: 'Search the federated three-layer RailWise engineering knowledge base: (1) local private SQLite PDF/Markdown/DOCX library (with page numbers and five-tier authority tags), (2) the 24-standard offline surveying/rail-transit/geotechnical catalog, and (3) the live public compiled wiki (703+ engineering docs at kb.railwise.cn). Automatically resolves five-tier standard authority precedence (district > municipal > provincial > national > internal).',
    inputSchema: z.toJSONSchema(kbSearchSchema),
    policy: 'auto',
    shouldAdvertiseInCatalog: () => true,
    execute: async (rawArgs, context) => {
      const parsed = kbSearchSchema.parse(rawArgs)
      const limit = parsed.limit ?? 6
      const scope = parsed.scope ?? 'all'
      const domain = parsed.domain ?? 'engineering'
      const onlyReviewed = parsed.onlyReviewed === true
      const includeOfflineStandards = scope === 'offline_standards' || (scope === 'all' && parsed.includeOfflineStandards !== false)
      const includePublicKb = scope === 'public_kb' || scope === 'all'
      const includeLocal = scope === 'local' || scope === 'all'
      const effectiveProjectId = parsed.projectId || context.workspace || undefined

      const localHits = (() => {
        if (!includeLocal) return undefined
        try {
          const store = options.getLocalKnowledgeStore?.() ?? null
          if (!store) return { available: false, totalMatches: 0, hits: [] }
          const hits = store.search({
            query: parsed.query,
            projectId: effectiveProjectId,
            limit
          })
          return {
            available: true,
            totalMatches: hits.length,
            hits
          }
        } catch {
          return { available: false, totalMatches: 0, hits: [] }
        }
      })()

      const [publicKb, offlineStandards] = await Promise.all([
        includePublicKb
          ? searchPublicKb({
              query: parsed.query,
              limit,
              domain,
              onlyReviewed,
              baseUrl: options.getPublicKbBaseUrl?.(),
              fetchImpl: options.fetchImpl
            })
          : Promise.resolve(undefined),
        Promise.resolve(
          includeOfflineStandards
            ? querySurveyStandards({ query: parsed.query, limit: Math.min(6, limit) })
            : undefined
        )
      ])

      // Build five-tier authority summary when multiple standards/docs match
      const authorityCandidates: AuthorityCandidate[] = []
      const seenCandidateKeys = new Set<string>()
      for (const hit of localHits?.hits ?? []) {
        const key = `local:${hit.docId}`
        if (seenCandidateKeys.has(key)) continue
        seenCandidateKeys.add(key)
        authorityCandidates.push({
          id: hit.docId,
          title: hit.docTitle,
          standardCode: hit.standardCode,
          authorityTier: hit.authorityTier,
          regionTag: hit.regionTag,
          status: 'active',
          sourceLayer: hit.layer,
          summary: hit.snippet.slice(0, 180)
        })
      }
      for (const match of offlineStandards?.matches ?? []) {
        const key = `std:${match.code}`
        if (seenCandidateKeys.has(key)) continue
        seenCandidateKeys.add(key)
        const inferred = inferStandardAuthority(`${match.code} ${match.title}`)
        authorityCandidates.push({
          id: match.code,
          title: match.title,
          standardCode: match.code,
          authorityTier: inferred.authorityTier,
          regionTag: inferred.regionTag,
          status: 'active',
          sourceLayer: 'public_kb',
          summary: match.summary.slice(0, 180)
        })
      }
      const authorityResolution =
        authorityCandidates.length > 0
          ? resolveStandardAuthority(authorityCandidates, { projectRegion: parsed.projectRegion })
          : undefined

      return {
        output: {
          query: parsed.query,
          scope,
          catalogVersion: SURVEY_STANDARDS_CATALOG_VERSION,
          ...(localHits ? { localLibrary: localHits } : {}),
          ...(publicKb ? { publicKb } : {}),
          ...(offlineStandards
            ? {
                offlineStandards: {
                  totalMatches: offlineStandards.totalMatches,
                  ...(offlineStandards.supersededWarning ? { supersededWarning: offlineStandards.supersededWarning } : {}),
                  matches: offlineStandards.matches
                }
              }
            : {}),
          ...(authorityResolution ? { authorityResolution } : {})
        }
      }
    }
  })

  const kbReadDocTool = LocalToolHost.defineTool({
    name: 'kb_read_public_doc',
    description: 'Read the Markdown full text of a public RailWise knowledge base document by its slug returned from kb_search.',
    inputSchema: z.toJSONSchema(kbReadDocSchema),
    policy: 'auto',
    shouldAdvertiseInCatalog: () => true,
    execute: async (rawArgs) => {
      const parsed = kbReadDocSchema.parse(rawArgs)
      const doc = await fetchPublicKbDocument({
        slug: parsed.slug,
        baseUrl: options.getPublicKbBaseUrl?.(),
        fetchImpl: options.fetchImpl
      })
      return { output: doc, isError: !doc.ok }
    }
  })

  const kbReadLocalPageTool = LocalToolHost.defineTool({
    name: 'kb_read_local_page',
    description: 'Read the extracted text chunks of a specific page (or full chunk window) from a local private knowledge base document returned by kb_search. Returns exact page metadata so the desktop app can open the original PDF page image.',
    inputSchema: z.toJSONSchema(kbReadLocalPageSchema),
    policy: 'auto',
    shouldAdvertiseInCatalog: () => true,
    execute: async (rawArgs) => {
      const parsed = kbReadLocalPageSchema.parse(rawArgs)
      const store = options.getLocalKnowledgeStore?.() ?? null
      if (!store) {
        return {
          output: { ok: false, error: 'Local private knowledge library is not initialized yet.' },
          isError: true
        }
      }
      const doc = store.getDocument(parsed.docId)
      if (!doc) {
        return {
          output: { ok: false, error: `Local knowledge document not found: ${parsed.docId}` },
          isError: true
        }
      }
      const chunks = store.getDocumentChunks(parsed.docId, {
        pageNumber: parsed.pageNumber,
        limit: parsed.limit ?? 20
      })
      return {
        output: {
          ok: true,
          doc: {
            id: doc.id,
            title: doc.title,
            format: doc.format,
            layer: doc.layer,
            authorityTier: doc.authorityTier,
            authorityLabel: AUTHORITY_TIER_LABELS_ZH[doc.authorityTier],
            standardCode: doc.standardCode,
            regionTag: doc.regionTag,
            pageCount: doc.pageCount
          },
          pageNumber: parsed.pageNumber ?? null,
          pageImageAvailable: doc.format === 'pdf' && Boolean(parsed.pageNumber),
          chunkCount: chunks.length,
          fullText: chunks.map((c) => c.content).join('\n\n'),
          chunks
        }
      }
    }
  })

  const kbResolveAuthorityTool = LocalToolHost.defineTool({
    name: 'kb_resolve_authority',
    description: 'Deterministically resolve conflicts among multiple engineering standards using the five-tier authority hierarchy (district > municipal > provincial > national > internal), project region matching, active-edition filtering, and stricter-limit precedence.',
    inputSchema: z.toJSONSchema(kbResolveAuthoritySchema),
    policy: 'auto',
    shouldAdvertiseInCatalog: () => true,
    execute: async (rawArgs) => {
      const parsed = kbResolveAuthoritySchema.parse(rawArgs)
      const resolution = resolveStandardAuthority(parsed.candidates, {
        projectRegion: parsed.projectRegion,
        preferStricterLimit: parsed.preferStricterLimit
      })
      return { output: resolution }
    }
  })

  const kbVerifyCitationsTool = LocalToolHost.defineTool({
    name: 'kb_verify_citations',
    description: 'Audit every Chinese engineering standard code (GB/JGJ/TB/CJJ/DB/DG/TJ) and titled standard citation in a draft or response. Flags superseded editions with explicit replacements and marks unknown/fabricated standards red.',
    inputSchema: z.toJSONSchema(kbVerifyCitationsSchema),
    policy: 'auto',
    shouldAdvertiseInCatalog: () => true,
    execute: async (rawArgs) => {
      const parsed = kbVerifyCitationsSchema.parse(rawArgs)
      const report = await verifyCitationsInText(parsed.text, {
        checkPublicKb: parsed.checkPublicKb !== false,
        baseUrl: options.getPublicKbBaseUrl?.(),
        fetchImpl: options.fetchImpl
      })
      return { output: report }
    }
  })

  const kbListStandardsTool = LocalToolHost.defineTool({
    name: 'kb_list_offline_standards',
    description: 'List all active and superseded surveying, rail-transit, monitoring, and geotechnical standards in the offline catalog.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    policy: 'auto',
    shouldAdvertiseInCatalog: () => true,
    execute: async () => ({ output: listSurveyStandards() })
  })

  return [{
    id: 'railwise-knowledge',
    kind: 'built-in',
    enabled: true,
    available: true,
    tools: [
      kbSearchTool,
      kbReadDocTool,
      kbReadLocalPageTool,
      kbResolveAuthorityTool,
      kbVerifyCitationsTool,
      kbListStandardsTool
    ]
  }]
}
