import { z } from 'zod'
import type { CapabilityToolProvider } from './capability-registry.js'
import { LocalToolHost } from './local-tool-host.js'
import {
  SURVEY_STANDARDS_CATALOG_VERSION,
  listSurveyStandards,
  querySurveyStandards
} from '../../engineering/survey-standards-catalog.js'
import { fetchPublicKbDocument, searchPublicKb } from '../../knowledge/public-kb-adapter.js'
import { verifyCitationsInText } from '../../knowledge/citation-verifier.js'

const kbSearchSchema = z.object({
  query: z.string().trim().min(1).max(240),
  limit: z.number().int().min(1).max(20).optional(),
  domain: z.enum(['engineering', 'all']).optional(),
  onlyReviewed: z.boolean().optional(),
  includeOfflineStandards: z.boolean().optional()
}).strict()

const kbReadDocSchema = z.object({
  slug: z.string().trim().min(1).max(240)
}).strict()

const kbVerifyCitationsSchema = z.object({
  text: z.string().trim().min(1).max(40_000),
  checkPublicKb: z.boolean().optional()
}).strict()

export interface KnowledgeToolProviderOptions {
  getPublicKbBaseUrl?: () => string | undefined
  fetchImpl?: typeof fetch
}

export function buildKnowledgeToolProviders(options: KnowledgeToolProviderOptions = {}): CapabilityToolProvider[] {
  const kbSearchTool = LocalToolHost.defineTool({
    name: 'kb_search',
    description: 'Search the federated RailWise engineering knowledge base: live public compiled wiki (703+ engineering docs at kb.railwise.cn via hybrid keyword+vector search, automatically filtering non-engineering noise) plus the 23-standard offline surveying, rail-transit, and geotechnical catalog.',
    inputSchema: z.toJSONSchema(kbSearchSchema),
    policy: 'auto',
    shouldAdvertiseInCatalog: () => true,
    execute: async (rawArgs) => {
      const parsed = kbSearchSchema.parse(rawArgs)
      const limit = parsed.limit ?? 6
      const domain = parsed.domain ?? 'engineering'
      const onlyReviewed = parsed.onlyReviewed === true
      const includeOfflineStandards = parsed.includeOfflineStandards !== false

      const [publicKb, offlineStandards] = await Promise.all([
        searchPublicKb({
          query: parsed.query,
          limit,
          domain,
          onlyReviewed,
          baseUrl: options.getPublicKbBaseUrl?.(),
          fetchImpl: options.fetchImpl
        }),
        Promise.resolve(
          includeOfflineStandards
            ? querySurveyStandards({ query: parsed.query, limit: Math.min(6, limit) })
            : undefined
        )
      ])

      return {
        output: {
          query: parsed.query,
          catalogVersion: SURVEY_STANDARDS_CATALOG_VERSION,
          publicKb,
          ...(offlineStandards
            ? {
                offlineStandards: {
                  totalMatches: offlineStandards.totalMatches,
                  ...(offlineStandards.supersededWarning ? { supersededWarning: offlineStandards.supersededWarning } : {}),
                  matches: offlineStandards.matches
                }
              }
            : {})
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
    tools: [kbSearchTool, kbReadDocTool, kbVerifyCitationsTool, kbListStandardsTool]
  }]
}
