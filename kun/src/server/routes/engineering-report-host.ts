import { z } from 'zod'
import { isAuthorized } from '../auth.js'
import { readJsonBody } from '../read-json-body.js'
import { jsonResponse, type JsonResponse } from '../response.js'
import type { Router } from '../router.js'
import { ERRORS } from './runtime-error.js'
import type { ServerRuntime } from './server-runtime.js'
import {
  CreateEngineeringReportRequestV1,
  ReportFieldProvenanceV1,
  ResolveReportConflictRequestV1,
  SubmitNarrativeRequestV1
} from '../../contracts/engineering-report-host.js'
import {
  EngineeringReportHost,
  EngineeringReportHostError
} from '../../delivery/engineering-report-host.js'
import { evaluateNarrativeGuardrails } from '../../delivery/narrative-guardrails.js'
import { evaluatePreExecutionGate } from '../../delivery/pre-execution-confirmation-gate.js'

const fallbackHosts = new WeakMap<ServerRuntime, EngineeringReportHost>()

function getHost(runtime: ServerRuntime): EngineeringReportHost {
  if (runtime.engineeringReportHost) return runtime.engineeringReportHost
  let host = fallbackHosts.get(runtime)
  if (!host) {
    host = new EngineeringReportHost({ inMemory: true })
    fallbackHosts.set(runtime, host)
  }
  return host
}

function authorize(request: Request, runtime: ServerRuntime): boolean {
  return isAuthorized(request.headers, runtime.runtimeToken, runtime.insecure)
}

function mapHostError(error: unknown): JsonResponse {
  if (error instanceof EngineeringReportHostError) {
    const status =
      error.code === 'not_found'
        ? 404
        : error.code === 'revision_conflict' || error.code === 'invalid_transition'
          ? 409
          : 400
    return jsonResponse({ code: error.code, message: error.message }, status)
  }
  if (error instanceof z.ZodError) {
    return ERRORS.validation(error.issues[0]?.message ?? 'invalid engineering report host payload')
  }
  return jsonResponse(
    { code: 'engineering_report_host_error', message: error instanceof Error ? error.message : String(error) },
    500
  )
}

const updateFieldsBodySchema = z.object({
  expectedRevision: z.number().int().positive(),
  groundedFields: z.array(ReportFieldProvenanceV1).max(500),
  allowedStandardCodes: z.array(z.string().trim().min(1).max(80)).max(200).optional(),
  actor: z.string().trim().min(1).max(120).optional()
}).strict()

const requestReviewBodySchema = z.object({
  expectedRevision: z.number().int().positive(),
  actor: z.string().trim().min(1).max(120).optional()
}).strict()

const isolatedReviewBodySchema = z.object({
  expectedRevision: z.number().int().positive(),
  useLlm: z.boolean().optional(),
  model: z.string().trim().min(1).max(200).optional(),
  providerId: z.string().trim().min(1).max(120).optional(),
  actor: z.string().trim().min(1).max(120).optional()
}).strict()

const finalizeBodySchema = z.object({
  expectedRevision: z.number().int().positive(),
  confirmedByHuman: z.boolean(),
  actor: z.string().trim().min(1).max(120).optional(),
  allowWithoutReview: z.boolean().optional()
}).strict()

const guardrailsCheckBodySchema = z.object({
  narrativeMarkdown: z.string().min(1).max(400_000),
  groundedFields: z.array(ReportFieldProvenanceV1).max(500).optional(),
  allowedNumbers: z.array(z.number().finite()).max(500).optional(),
  allowedStandardCodes: z.array(z.string().trim().min(1).max(80)).max(200).optional(),
  enforceNumericGrounding: z.boolean().optional(),
  checkPublicKb: z.boolean().optional()
}).strict()

export function registerEngineeringReportHostRoutes(
  router: Router,
  runtime: ServerRuntime
): void {
  const base = '/v1/engineering/reports/host'

  router.add('POST', '/v1/engineering/reports/guardrails/check', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 2 * 1024 * 1024)
    if (!body.ok) return body.response
    const parsed = guardrailsCheckBodySchema.safeParse(body.value)
    if (!parsed.success) {
      return ERRORS.validation(parsed.error.issues[0]?.message ?? 'invalid guardrail check payload')
    }
    const evaluation = await evaluateNarrativeGuardrails(parsed.data)
    return jsonResponse(evaluation)
  })

  router.add('POST', '/v1/engineering/plans/confirmation-gate', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 1024 * 1024)
    if (!body.ok) return body.response
    try {
      const gate = evaluatePreExecutionGate(body.value)
      return jsonResponse({ gate })
    } catch (error) {
      return mapHostError(error)
    }
  })

  router.add('GET', base, async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const projectId = (new URL(request.url).searchParams.get('projectId') ?? '').trim() || undefined
    return jsonResponse({ reports: getHost(runtime).listReports(projectId) })
  })

  router.add('POST', base, async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 2 * 1024 * 1024)
    if (!body.ok) return body.response
    try {
      const parsed = CreateEngineeringReportRequestV1.parse(body.value)
      const report = await getHost(runtime).createReport(parsed)
      return jsonResponse({ report }, 201)
    } catch (error) {
      return mapHostError(error)
    }
  })

  router.add('GET', `${base}/:id`, async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const report = getHost(runtime).getReport(ctx.params.id)
    if (!report) return ERRORS.notFound(`工程报告宿主不存在：${ctx.params.id}`)
    return jsonResponse({ report })
  })

  router.add('POST', `${base}/:id/grounded-fields`, async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 2 * 1024 * 1024)
    if (!body.ok) return body.response
    try {
      const parsed = updateFieldsBodySchema.parse(body.value)
      const report = await getHost(runtime).updateGroundedFields(ctx.params.id, parsed)
      return jsonResponse({ report })
    } catch (error) {
      return mapHostError(error)
    }
  })

  router.add('POST', `${base}/:id/submit-narrative`, async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 2 * 1024 * 1024)
    if (!body.ok) return body.response
    try {
      const parsed = SubmitNarrativeRequestV1.parse(body.value)
      const result = await getHost(runtime).submitNarrative(ctx.params.id, parsed)
      return jsonResponse(result)
    } catch (error) {
      return mapHostError(error)
    }
  })

  router.add('POST', `${base}/:id/conflicts/:conflictId/resolve`, async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 1024 * 1024)
    if (!body.ok) return body.response
    try {
      const raw = body.value && typeof body.value === 'object' ? body.value as Record<string, unknown> : {}
      const parsed = ResolveReportConflictRequestV1.parse({
        ...raw,
        conflictId: ctx.params.conflictId
      })
      const report = await getHost(runtime).resolveConflict(ctx.params.id, parsed)
      return jsonResponse({ report })
    } catch (error) {
      return mapHostError(error)
    }
  })

  router.add('POST', `${base}/:id/request-review`, async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request)
    if (!body.ok) return body.response
    try {
      const parsed = requestReviewBodySchema.parse(body.value)
      const report = await getHost(runtime).requestReview(ctx.params.id, parsed)
      return jsonResponse({ report })
    } catch (error) {
      return mapHostError(error)
    }
  })

  router.add('POST', `${base}/:id/isolated-review`, async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request)
    if (!body.ok) return body.response
    try {
      const parsed = isolatedReviewBodySchema.parse(body.value)
      const result = await getHost(runtime).runIsolatedReview(ctx.params.id, {
        expectedRevision: parsed.expectedRevision,
        useLlm: parsed.useLlm,
        model: parsed.model ?? runtime.isolatedReviewDefaultModel,
        providerId: parsed.providerId,
        modelClient: runtime.isolatedReviewModelClient,
        actor: parsed.actor
      })
      return jsonResponse({
        report: result.state,
        review: result.review,
        packetSha256: result.packet.packetSha256,
        authorThreadHistoryIncluded: result.packet.authorThreadHistoryIncluded
      })
    } catch (error) {
      return mapHostError(error)
    }
  })

  router.add('POST', `${base}/:id/finalize`, async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request)
    if (!body.ok) return body.response
    try {
      const parsed = finalizeBodySchema.parse(body.value)
      const report = await getHost(runtime).finalizeReport(ctx.params.id, parsed)
      return jsonResponse({ report })
    } catch (error) {
      return mapHostError(error)
    }
  })
}
