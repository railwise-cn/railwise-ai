import { z } from 'zod'
import type { Router } from '../router.js'
import type { ServerRuntime } from './server-runtime.js'
import { isAuthorized } from '../auth.js'
import { jsonResponse } from '../response.js'
import { readJsonBody } from '../read-json-body.js'
import { ERRORS } from './runtime-error.js'
import { listSurveyStandards, querySurveyStandards, SURVEY_STANDARD_CLAUSES } from '../../engineering/survey-standards-catalog.js'
import { fetchPublicKbCatalog, fetchPublicKbDocument, searchPublicKb } from '../../knowledge/public-kb-adapter.js'
import { verifyCitationsInText } from '../../knowledge/citation-verifier.js'

const verifyCitationsBodySchema = z.object({
  text: z.string().min(1).max(60_000),
  checkPublicKb: z.boolean().optional()
}).strict()

function authorize(request: Request, runtime: ServerRuntime): boolean {
  return isAuthorized(request.headers, runtime.runtimeToken, runtime.insecure)
}

export function registerKnowledgeRoutes(router: Router, runtime: ServerRuntime): void {
  router.add('GET', '/v1/knowledge/standards', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const summary = listSurveyStandards()
    const standardsWithClauses = summary.standards.map((std) => ({
      ...std,
      clauses: SURVEY_STANDARD_CLAUSES.filter((c) => c.code === std.code)
    }))
    return jsonResponse({ ...summary, standards: standardsWithClauses })
  })

  router.add('GET', '/v1/knowledge/catalog', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const url = new URL(request.url)
    const category = (url.searchParams.get('category') ?? '').trim() || undefined
    const query = (url.searchParams.get('q') ?? url.searchParams.get('query') ?? '').trim() || undefined
    const domain = url.searchParams.get('domain') === 'all' ? 'all' : 'engineering'
    const onlyReviewed = url.searchParams.get('onlyReviewed') === 'true'
    const rawOffset = Number(url.searchParams.get('offset') ?? '0')
    const rawLimit = Number(url.searchParams.get('limit') ?? '24')
    const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(60, Math.floor(rawLimit))) : 24
    const catalog = await fetchPublicKbCatalog({
      category,
      query,
      domain,
      onlyReviewed,
      offset,
      limit
    })
    return jsonResponse(catalog)
  })

  router.add('GET', '/v1/knowledge/search', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const url = new URL(request.url)
    const query = (url.searchParams.get('q') ?? url.searchParams.get('query') ?? '').trim()
    if (!query) return ERRORS.validation('query parameter `q` is required')
    const rawLimit = Number(url.searchParams.get('limit') ?? '6')
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(20, Math.round(rawLimit))) : 6
    const domain = url.searchParams.get('domain') === 'all' ? 'all' : 'engineering'
    const onlyReviewed = url.searchParams.get('onlyReviewed') === 'true'
    const [publicKb, offlineStandards] = await Promise.all([
      searchPublicKb({ query, limit, domain, onlyReviewed }),
      Promise.resolve(querySurveyStandards({ query, limit: Math.min(10, limit) }))
    ])
    return jsonResponse({ query, publicKb, offlineStandards })
  })

  router.add('GET', '/v1/knowledge/doc', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const url = new URL(request.url)
    const slug = (url.searchParams.get('slug') ?? '').trim()
    if (!slug) return ERRORS.validation('query parameter `slug` is required')
    const doc = await fetchPublicKbDocument({ slug })
    return jsonResponse(doc, doc.ok ? 200 : 502)
  })

  router.add('POST', '/v1/knowledge/verify-citations', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request)
    if (!body.ok) return body.response
    const parsed = verifyCitationsBodySchema.safeParse(body.value)
    if (!parsed.success) {
      return ERRORS.validation(parsed.error.issues[0]?.message ?? 'invalid verify-citations payload')
    }
    const report = await verifyCitationsInText(parsed.data.text, {
      checkPublicKb: parsed.data.checkPublicKb === true
    })
    return jsonResponse(report)
  })
}
