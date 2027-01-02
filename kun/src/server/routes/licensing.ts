import { z } from 'zod'
import { isAuthorized } from '../auth.js'
import { readJsonBody } from '../read-json-body.js'
import { jsonResponse, type JsonResponse } from '../response.js'
import type { Router } from '../router.js'
import { ERRORS } from './runtime-error.js'
import type { ServerRuntime } from './server-runtime.js'
import { RwlicLicenseEngine, RwlicLicenseError } from '../../licensing/rwlic-license-engine.js'
import { inspectTunnelSurfaceDefects } from '../../engineering/tunnel-vision-defect-engine.js'

const fallbackLicenseEngines = new WeakMap<ServerRuntime, RwlicLicenseEngine>()

function getLicenseEngine(runtime: ServerRuntime): RwlicLicenseEngine {
  if (runtime.licenseEngine) return runtime.licenseEngine
  let engine = fallbackLicenseEngines.get(runtime)
  if (!engine) {
    engine = new RwlicLicenseEngine({ inMemory: true })
    fallbackLicenseEngines.set(runtime, engine)
  }
  return engine
}

function authorize(request: Request, runtime: ServerRuntime): boolean {
  return isAuthorized(request.headers, runtime.runtimeToken, runtime.insecure)
}

const importLicenseBodySchema = z
  .object({
    envelope: z.unknown(),
    allowSelfSignedPreview: z.boolean().optional()
  })
  .strict()

function mapLicenseError(error: unknown): JsonResponse {
  if (error instanceof RwlicLicenseError) {
    const status = error.code === 'invalid_format' ? 400 : 403
    return jsonResponse({ code: error.code, message: error.message }, status)
  }
  if (error instanceof z.ZodError) {
    return ERRORS.validation(error.issues[0]?.message ?? 'Invalid licensing payload')
  }
  return jsonResponse(
    { code: 'licensing_error', message: error instanceof Error ? error.message : String(error) },
    500
  )
}

export function registerLicensingAndVisionRoutes(router: Router, runtime: ServerRuntime): void {
  router.add('GET', '/v1/licensing/status', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return jsonResponse({ status: getLicenseEngine(runtime).getStatus() })
  })

  router.add('POST', '/v1/licensing/import', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 512 * 1024)
    if (!body.ok) return body.response
    const parsed = importLicenseBodySchema.safeParse(body.value)
    if (!parsed.success) {
      return ERRORS.validation(parsed.error.issues[0]?.message ?? 'Invalid license import body')
    }
    try {
      const status = getLicenseEngine(runtime).importLicense(parsed.data.envelope, {
        allowSelfSignedPreview: parsed.data.allowSelfSignedPreview
      })
      return jsonResponse({ status })
    } catch (error) {
      return mapLicenseError(error)
    }
  })

  router.add('DELETE', '/v1/licensing/current', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const status = getLicenseEngine(runtime).clearLicense()
    return jsonResponse({ status })
  })

  router.add('POST', '/v1/engineering/vision/tunnel-defects/inspect', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 2 * 1024 * 1024)
    if (!body.ok) return body.response
    try {
      const inspection = inspectTunnelSurfaceDefects(body.value)
      return jsonResponse({ inspection })
    } catch (error) {
      if (error instanceof z.ZodError) {
        return ERRORS.validation(error.issues[0]?.message ?? 'Invalid tunnel defect inspection request')
      }
      return jsonResponse(
        { code: 'vision_inspection_error', message: error instanceof Error ? error.message : String(error) },
        500
      )
    }
  })
}
