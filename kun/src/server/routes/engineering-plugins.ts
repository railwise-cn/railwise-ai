import { z } from 'zod'
import { isAuthorized } from '../auth.js'
import { readJsonBody } from '../read-json-body.js'
import { jsonResponse, type JsonResponse } from '../response.js'
import type { Router } from '../router.js'
import { ERRORS } from './runtime-error.js'
import type { ServerRuntime } from './server-runtime.js'
import {
  EngineeringPluginHost,
  EngineeringPluginHostError
} from '../../plugins/engineering-plugin-host.js'
import {
  MonitorPackDomainV1,
  PluginUiEventKindV1
} from '../../contracts/engineering-plugin-protocol.js'

const fallbackPluginHosts = new WeakMap<ServerRuntime, EngineeringPluginHost>()

function getPluginHost(runtime: ServerRuntime): EngineeringPluginHost {
  if (runtime.engineeringPluginHost) return runtime.engineeringPluginHost
  let host = fallbackPluginHosts.get(runtime)
  if (!host) {
    host = new EngineeringPluginHost({ inMemory: true })
    fallbackPluginHosts.set(runtime, host)
  }
  return host
}

function authorize(request: Request, runtime: ServerRuntime): boolean {
  return isAuthorized(request.headers, runtime.runtimeToken, runtime.insecure)
}

function mapPluginError(error: unknown): JsonResponse {
  if (error instanceof EngineeringPluginHostError) {
    const status =
      error.code === 'not_found'
        ? 404
        : error.code === 'permission_denied' || error.code === 'signature_invalid'
          ? 403
          : 400
    return jsonResponse({ code: error.code, message: error.message }, status)
  }
  if (error instanceof z.ZodError) {
    return ERRORS.validation(error.issues[0]?.message ?? 'invalid engineering plugin payload')
  }
  return jsonResponse(
    { code: 'engineering_plugin_error', message: error instanceof Error ? error.message : String(error) },
    500
  )
}

const registerPluginBodySchema = z
  .object({
    manifest: z.unknown(),
    signature: z.unknown().optional(),
    signedFiles: z.record(z.string(), z.string()).optional(),
    requireVerifiedSignature: z.boolean().optional()
  })
  .strict()

const uiEventBodySchema = z
  .object({
    direction: z.enum(['host_to_plugin', 'plugin_to_host']),
    kind: PluginUiEventKindV1,
    payload: z.record(z.string(), z.unknown()).optional()
  })
  .strict()

const installMonitorPackBodySchema = z
  .object({
    manifest: z.unknown(),
    files: z.record(z.string(), z.string()).optional(),
    signature: z.unknown().optional(),
    requireVerifiedSignature: z.boolean().optional()
  })
  .strict()

const toggleMonitorPackBodySchema = z
  .object({
    enabled: z.boolean()
  })
  .strict()

export function registerEngineeringPluginRoutes(
  router: Router,
  runtime: ServerRuntime
): void {
  const pluginsBase = '/v1/engineering/plugins'
  const packsBase = '/v1/engineering/monitorpacks'

  router.add('GET', pluginsBase, async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const host = getPluginHost(runtime)
    return jsonResponse({ plugins: host.listPlugins() })
  })

  router.add('POST', `${pluginsBase}/register`, async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 2 * 1024 * 1024)
    if (!body.ok) return body.response
    const parsed = registerPluginBodySchema.safeParse(body.value)
    if (!parsed.success) return ERRORS.validation(parsed.error.issues[0]?.message ?? 'invalid plugin registration')
    try {
      const plugin = getPluginHost(runtime).registerLocalHttpPlugin(parsed.data.manifest, {
        signatureEnvelope: parsed.data.signature as never,
        signedFiles: parsed.data.signedFiles,
        requireVerifiedSignature: parsed.data.requireVerifiedSignature
      })
      return jsonResponse({ plugin }, 201)
    } catch (error) {
      return mapPluginError(error)
    }
  })

  router.add('GET', `${pluginsBase}/:pluginId/health`, async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    try {
      const health = await getPluginHost(runtime).checkHealth(decodeURIComponent(ctx.params.pluginId ?? ''))
      return jsonResponse({ health })
    } catch (error) {
      return mapPluginError(error)
    }
  })

  router.add('GET', `${pluginsBase}/:pluginId/manifest`, async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    try {
      const manifest = await getPluginHost(runtime).getManifest(decodeURIComponent(ctx.params.pluginId ?? ''))
      return jsonResponse({ manifest })
    } catch (error) {
      return mapPluginError(error)
    }
  })

  router.add('POST', `${pluginsBase}/:pluginId/invoke`, async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 2 * 1024 * 1024)
    if (!body.ok) return body.response
    try {
      const result = await getPluginHost(runtime).invoke(decodeURIComponent(ctx.params.pluginId ?? ''), body.value)
      return jsonResponse({ result }, result.ok ? 200 : 422)
    } catch (error) {
      return mapPluginError(error)
    }
  })

  router.add('GET', `${pluginsBase}/:pluginId/ui-events`, async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const events = getPluginHost(runtime).listUiEvents(decodeURIComponent(ctx.params.pluginId ?? ''))
    return jsonResponse({ events })
  })

  router.add('POST', `${pluginsBase}/:pluginId/ui-events`, async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 512 * 1024)
    if (!body.ok) return body.response
    const parsed = uiEventBodySchema.safeParse(body.value)
    if (!parsed.success) return ERRORS.validation(parsed.error.issues[0]?.message ?? 'invalid ui-event payload')
    try {
      const event = await getPluginHost(runtime).dispatchUiEvent(
        decodeURIComponent(ctx.params.pluginId ?? ''),
        parsed.data
      )
      return jsonResponse({ event }, 201)
    } catch (error) {
      return mapPluginError(error)
    }
  })

  // ==================== .monitorpack routes ====================

  router.add('GET', packsBase, async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const url = new URL(request.url)
    const rawDomain = url.searchParams.get('domain')
    const domain = rawDomain ? MonitorPackDomainV1.safeParse(rawDomain) : null
    const host = getPluginHost(runtime)
    return jsonResponse({
      packs: host.listMonitorPacks(),
      effectiveThresholds: host.resolveEffectiveThresholds(domain?.success ? domain.data : undefined)
    })
  })

  router.add('POST', `${packsBase}/install`, async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 2 * 1024 * 1024)
    if (!body.ok) return body.response
    const parsed = installMonitorPackBodySchema.safeParse(body.value)
    if (!parsed.success) return ERRORS.validation(parsed.error.issues[0]?.message ?? 'invalid monitorpack install payload')
    try {
      const result = getPluginHost(runtime).installMonitorPack(parsed.data)
      return jsonResponse(result, result.hotSwapped ? 200 : 201)
    } catch (error) {
      return mapPluginError(error)
    }
  })

  router.add('POST', `${packsBase}/:packId/toggle`, async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request, 64 * 1024)
    if (!body.ok) return body.response
    const parsed = toggleMonitorPackBodySchema.safeParse(body.value)
    if (!parsed.success) return ERRORS.validation(parsed.error.issues[0]?.message ?? 'invalid toggle payload')
    try {
      const record = getPluginHost(runtime).toggleMonitorPack(
        decodeURIComponent(ctx.params.packId ?? ''),
        parsed.data.enabled
      )
      return jsonResponse({ record })
    } catch (error) {
      return mapPluginError(error)
    }
  })

  router.add('DELETE', `${packsBase}/:packId`, async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const removed = getPluginHost(runtime).removeMonitorPack(decodeURIComponent(ctx.params.packId ?? ''))
    return jsonResponse({ removed }, removed ? 200 : 404)
  })
}
