import { z } from 'zod'
import { isAuthorized } from '../auth.js'
import { readJsonBody } from '../read-json-body.js'
import { jsonResponse, type JsonResponse } from '../response.js'
import type { Router } from '../router.js'
import { ERRORS } from './runtime-error.js'
import type { ServerRuntime } from './server-runtime.js'
import { CadSafeMcpEngine, CadSafeMcpError } from '../../cad/cad-safe-mcp-engine.js'

const fallbackCadEngines = new WeakMap<ServerRuntime, CadSafeMcpEngine>()

function getCadEngine(runtime: ServerRuntime): CadSafeMcpEngine {
  if (runtime.cadSafeMcpEngine) return runtime.cadSafeMcpEngine
  let engine = fallbackCadEngines.get(runtime)
  if (!engine) {
    engine = new CadSafeMcpEngine({ inMemory: true })
    fallbackCadEngines.set(runtime, engine)
  }
  return engine
}

function authorize(request: Request, runtime: ServerRuntime): boolean {
  return isAuthorized(request.headers, runtime.runtimeToken, runtime.insecure)
}

function mapCadError(error: unknown): JsonResponse {
  if (error instanceof CadSafeMcpError) {
    const status =
      error.code === 'plan_not_found' || error.code === 'undo_group_not_found'
        ? 404
        : error.code === 'preview_token_required' ||
            error.code === 'preview_token_invalid' ||
            error.code === 'preview_token_expired' ||
            error.code === 'preview_token_reused' ||
            error.code === 'digest_mismatch' ||
            error.code === 'path_outside_workspace' ||
            error.code === 'unsafe_com_script'
          ? 403
          : error.code === 'already_rolled_back'
            ? 409
            : 400
    return jsonResponse({ code: error.code, message: error.message }, status)
  }
  if (error instanceof z.ZodError) {
    return ERRORS.validation(error.issues[0]?.message ?? 'invalid CAD payload')
  }
  return jsonResponse(
    { code: 'cad_engine_error', message: error instanceof Error ? error.message : String(error) },
    500
  )
}

export function registerEngineeringCadRoutes(router: Router, runtime: ServerRuntime): void {
  const base = '/v1/engineering/cad'

  router.add('GET', `${base}/standard-nodes`, async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return jsonResponse({ nodes: getCadEngine(runtime).listStandardNodes() })
  })

  router.add('POST', `${base}/plan`, async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 4 * 1024 * 1024)
    if (!body.ok) return body.response
    try {
      const plan = getCadEngine(runtime).planEdit(body.value)
      return jsonResponse({ plan }, 201)
    } catch (error) {
      return mapCadError(error)
    }
  })

  router.add('POST', `${base}/apply`, async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 1024 * 1024)
    if (!body.ok) return body.response
    try {
      const result = getCadEngine(runtime).applyEdit(body.value)
      return jsonResponse(result)
    } catch (error) {
      return mapCadError(error)
    }
  })

  router.add('GET', `${base}/undo-groups`, async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return jsonResponse({ undoGroups: getCadEngine(runtime).listUndoGroups() })
  })

  router.add('POST', `${base}/undo-groups/:undoGroupId/rollback`, async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    try {
      const undoGroupId = decodeURIComponent(ctx.params.undoGroupId ?? '')
      const result = getCadEngine(runtime).rollbackUndoGroup(undoGroupId)
      return jsonResponse(result)
    } catch (error) {
      return mapCadError(error)
    }
  })
}
