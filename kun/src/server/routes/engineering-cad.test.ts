import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Router } from '../router.js'
import { registerEngineeringCadRoutes } from './engineering-cad.js'
import type { ServerRuntime } from './server-runtime.js'
import { CadSafeMcpEngine } from '../../cad/cad-safe-mcp-engine.js'

function makeRuntime(dataDir: string): ServerRuntime {
  return {
    runtimeToken: 'test-token',
    insecure: false,
    cadSafeMcpEngine: new CadSafeMcpEngine({ dataDir })
  } as unknown as ServerRuntime
}

async function callRoute(
  router: Router,
  method: string,
  pathname: string,
  body?: unknown
): Promise<{ status: number; json: Record<string, unknown> }> {
  const matched = router.match(method, pathname)
  if (!matched) throw new Error(`Route not found: ${method} ${pathname}`)
  const request = new Request(`http://127.0.0.1${pathname}`, {
    method,
    headers: {
      authorization: 'Bearer test-token',
      ...(body !== undefined ? { 'content-type': 'application/json' } : {})
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  })
  const res = await matched.handler(request, { params: matched.params })
  if (res instanceof Response) {
    return { status: res.status, json: JSON.parse(await res.text()) as Record<string, unknown> }
  }
  return {
    status: res.status,
    json: (typeof res.body === 'string' ? JSON.parse(res.body) : res.body) as Record<string, unknown>
  }
}

describe('Wave B2: engineering CAD HTTP routes', () => {
  it('supports standard-nodes -> plan -> reject invalid token -> apply -> undo-groups -> rollback lifecycle', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rw-cad-routes-'))
    try {
      const router = new Router()
      registerEngineeringCadRoutes(router, makeRuntime(dir))

      const nodesRes = await callRoute(router, 'GET', '/v1/engineering/cad/standard-nodes')
      expect(nodesRes.status).toBe(200)
      expect((nodesRes.json.nodes as unknown[]).length).toBe(6)

      const planRes = await callRoute(router, 'POST', '/v1/engineering/cad/plan', {
        preset: 'pit-monitoring-plan',
        backend: 'dxf-offline',
        targetFileName: 'metro-pit.dxf'
      })
      expect(planRes.status).toBe(201)
      const plan = planRes.json.plan as {
        planId: string
        previewToken: string
        undoGroupId: string
        planDigestSha256: string
      }

      // Invalid token returns 403
      const badApply = await callRoute(router, 'POST', '/v1/engineering/cad/apply', {
        planId: plan.planId,
        previewToken: 'bad-token'
      })
      expect(badApply.status).toBe(403)
      expect(badApply.json.code).toBe('preview_token_invalid')

      // Valid apply succeeds
      const applyRes = await callRoute(router, 'POST', '/v1/engineering/cad/apply', {
        planId: plan.planId,
        previewToken: plan.previewToken,
        expectedDigestSha256: plan.planDigestSha256,
        outputDir: dir,
        workspaceRoot: dir
      })
      expect(applyRes.status).toBe(200)
      expect(applyRes.json.ok).toBe(true)

      const listRes = await callRoute(router, 'GET', '/v1/engineering/cad/undo-groups')
      expect(listRes.status).toBe(200)
      expect((listRes.json.undoGroups as unknown[]).length).toBe(1)

      const rollbackRes = await callRoute(
        router,
        'POST',
        `/v1/engineering/cad/undo-groups/${encodeURIComponent(plan.undoGroupId)}/rollback`
      )
      expect(rollbackRes.status).toBe(200)
      expect((rollbackRes.json.undoGroup as { status: string }).status).toBe('rolled_back')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
