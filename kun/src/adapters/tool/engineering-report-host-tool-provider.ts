import { z } from 'zod'
import type { CapabilityToolProvider } from './capability-registry.js'
import { LocalToolHost } from './local-tool-host.js'
import {
  ReportFieldProvenanceV1
} from '../../contracts/engineering-report-host.js'
import {
  EngineeringReportHost,
  EngineeringReportHostError
} from '../../delivery/engineering-report-host.js'

const reportCreateHostSchema = z.object({
  reportId: z.string().trim().min(1).max(128).optional(),
  projectId: z.string().trim().min(1).max(128),
  title: z.string().trim().min(1).max(240),
  groundedFields: z.array(ReportFieldProvenanceV1).max(500).default([]),
  allowedStandardCodes: z.array(z.string().trim().min(1).max(80)).max(200).optional(),
  narrativeMarkdown: z.string().max(400_000).optional()
}).strict()

const reportSubmitNarrativeSchema = z.object({
  reportId: z.string().trim().min(1).max(128),
  expectedRevision: z.number().int().positive(),
  narrativeMarkdown: z.string().min(1).max(400_000),
  requestReview: z.boolean().optional(),
  checkPublicKb: z.boolean().optional()
}).strict()

const reportResolveConflictSchema = z.object({
  reportId: z.string().trim().min(1).max(128),
  expectedRevision: z.number().int().positive(),
  conflictId: z.string().trim().min(1).max(128),
  choice: z.enum(['computed', 'drafted']),
  resolutionNote: z.string().trim().max(1_000).optional(),
  applyToNarrative: z.boolean().optional()
}).strict()

const reportGetStateSchema = z.object({
  reportId: z.string().trim().min(1).max(128).optional(),
  projectId: z.string().trim().min(1).max(128).optional()
}).strict()

const reportRunIsolatedReviewSchema = z.object({
  reportId: z.string().trim().min(1).max(128),
  expectedRevision: z.number().int().positive(),
  useLlm: z.boolean().optional()
}).strict()

function formatHostError(error: unknown): { error: string; code?: string } {
  if (error instanceof EngineeringReportHostError) {
    return { error: error.message, code: error.code }
  }
  return { error: error instanceof Error ? error.message : String(error) }
}

export function buildEngineeringReportHostToolProviders(
  getHost: () => EngineeringReportHost,
  options: {
    getIsolatedModelClient?: () => import('../../ports/model-client.js').ModelClient | undefined
    getDefaultModel?: () => string | undefined
  } = {}
): CapabilityToolProvider[] {
  const createHostTool = LocalToolHost.defineTool({
    name: 'report_create_host',
    description:
      'Initialize a deterministic EngineeringReport host state machine with grounded computation/dataset/standard field provenance before authoring narrative text.',
    inputSchema: z.toJSONSchema(reportCreateHostSchema),
    policy: 'auto',
    shouldAdvertiseInCatalog: () => true,
    execute: async (rawArgs) => {
      try {
        const parsed = reportCreateHostSchema.parse(rawArgs)
        const state = await getHost().createReport({ ...parsed, actor: 'agent' })
        return { output: state }
      } catch (error) {
        return { output: formatHostError(error), isError: true }
      }
    }
  })

  const submitNarrativeTool = LocalToolHost.defineTool({
    name: 'report_submit_narrative',
    description:
      'Submit authored Markdown narrative to the deterministic EngineeringReport host. Enforces 4 hard guardrails (UNGROUNDED_NUMBER, FORBIDDEN_COMPLIANCE_WORD, LAZY_VAGUE_PHRASE, UNVERIFIED_CITATION) and opens structured 2-way conflicts whenever narrative values diverge from grounded computations.',
    inputSchema: z.toJSONSchema(reportSubmitNarrativeSchema),
    policy: 'auto',
    shouldAdvertiseInCatalog: () => true,
    execute: async (rawArgs) => {
      try {
        const parsed = reportSubmitNarrativeSchema.parse(rawArgs)
        const result = await getHost().submitNarrative(parsed.reportId, {
          expectedRevision: parsed.expectedRevision,
          narrativeMarkdown: parsed.narrativeMarkdown,
          requestReview: parsed.requestReview,
          checkPublicKb: parsed.checkPublicKb,
          actor: 'agent'
        })
        return {
          output: result,
          ...(result.accepted ? {} : { isError: false })
        }
      } catch (error) {
        return { output: formatHostError(error), isError: true }
      }
    }
  })

  const resolveConflictTool = LocalToolHost.defineTool({
    name: 'report_resolve_conflict',
    description:
      'Resolve an open numeric conflict on an EngineeringReport host by choosing either the deterministic computed value (auto-patching the narrative) or the drafted value with a mandatory engineering rationale.',
    inputSchema: z.toJSONSchema(reportResolveConflictSchema),
    policy: 'auto',
    shouldAdvertiseInCatalog: () => true,
    execute: async (rawArgs) => {
      try {
        const parsed = reportResolveConflictSchema.parse(rawArgs)
        const state = await getHost().resolveConflict(parsed.reportId, {
          expectedRevision: parsed.expectedRevision,
          conflictId: parsed.conflictId,
          choice: parsed.choice,
          resolutionNote: parsed.resolutionNote,
          applyToNarrative: parsed.applyToNarrative,
          actor: 'engineer'
        })
        return { output: state }
      } catch (error) {
        return { output: formatHostError(error), isError: true }
      }
    }
  })

  const getStateTool = LocalToolHost.defineTool({
    name: 'report_get_state',
    description:
      'Inspect the current EngineeringReport deterministic host state (status, revision, grounded fields, 4-layer guardrail report, open conflicts, and review summary).',
    inputSchema: z.toJSONSchema(reportGetStateSchema),
    policy: 'auto',
    shouldAdvertiseInCatalog: () => true,
    execute: async (rawArgs) => {
      try {
        const parsed = reportGetStateSchema.parse(rawArgs)
        const host = getHost()
        if (parsed.reportId) {
          const state = host.getReport(parsed.reportId)
          if (!state) {
            return { output: { error: `工程报告宿主不存在：${parsed.reportId}`, code: 'not_found' }, isError: true }
          }
          return { output: state }
        }
        return { output: { reports: host.listReports(parsed.projectId) } }
      } catch (error) {
        return { output: formatHostError(error), isError: true }
      }
    }
  })

  const runIsolatedReviewTool = LocalToolHost.defineTool({
    name: 'report_run_isolated_review',
    description:
      'Trigger a physically isolated independent engineering review ("编审分离") with ZERO authoring conversation history. Evaluates grounded data provenance, narrative, guardrails, and cited standards, and records an AI-assisted review summary with mandatory disclaimer.',
    inputSchema: z.toJSONSchema(reportRunIsolatedReviewSchema),
    policy: 'auto',
    shouldAdvertiseInCatalog: () => true,
    execute: async (rawArgs, context) => {
      try {
        const parsed = reportRunIsolatedReviewSchema.parse(rawArgs)
        const result = await getHost().runIsolatedReview(parsed.reportId, {
          expectedRevision: parsed.expectedRevision,
          modelClient: options.getIsolatedModelClient?.(),
          model: options.getDefaultModel?.(),
          useLlm: parsed.useLlm,
          signal: context.abortSignal,
          actor: 'isolated_reviewer'
        })
        return {
          output: {
            report: result.state,
            review: result.review,
            isolatedContextVerified: result.review.isolatedContextVerified,
            packetSha256: result.packet.packetSha256
          }
        }
      } catch (error) {
        return { output: formatHostError(error), isError: true }
      }
    }
  })

  return [
    {
      id: 'engineering-report-host',
      kind: 'built-in',
      enabled: true,
      available: true,
      tools: [createHostTool, submitNarrativeTool, resolveConflictTool, runIsolatedReviewTool, getStateTool]
    }
  ]
}
