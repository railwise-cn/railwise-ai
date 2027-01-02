import { generateKeyPairSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { Router } from '../router.js'
import { registerLicensingAndVisionRoutes } from './licensing.js'
import type { ServerRuntime } from './server-runtime.js'
import { RwlicLicenseEngine, signRwlicLicense } from '../../licensing/rwlic-license-engine.js'
import { buildDemoTunnelDefects } from '../../engineering/tunnel-vision-defect-engine.js'

async function reqJson(router: Router, method: string, path: string, body?: unknown) {
  const matched = router.match(method, path)
  expect(matched).toBeTruthy()
  const req = new Request(`http://127.0.0.1${path}`, {
    method,
    headers: {
      authorization: 'Bearer test-token',
      ...(body !== undefined ? { 'content-type': 'application/json' } : {})
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  })
  const out = await matched!.handler(req, { params: matched!.params })
  if (out instanceof Response) {
    return { status: out.status, json: JSON.parse(await out.text()) }
  }
  return { status: out.status, json: typeof out.body === 'string' ? JSON.parse(out.body) : out.body }
}

describe('Wave B3: licensing & RuiJian tunnel vision HTTP routes', () => {
  it('supports /v1/licensing/* lifecycle and /v1/engineering/vision/tunnel-defects/inspect', async () => {
    const keys = generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
    })
    const engine = new RwlicLicenseEngine({
      inMemory: true,
      trustedPublicKeys: { 'rw-k1': keys.publicKey }
    })
    const router = new Router()
    registerLicensingAndVisionRoutes(router, {
      runtimeToken: 'test-token',
      insecure: false,
      licenseEngine: engine
    } as unknown as ServerRuntime)

    const initial = await reqJson(router, 'GET', '/v1/licensing/status')
    expect(initial.status).toBe(200)
    expect(initial.json.status.edition).toBe('community')
    expect(initial.json.status.openCoreCommunityUnlocked).toBe(true)

    const envelope = signRwlicLicense(
      {
        schemaVersion: 1,
        licenseId: 'RWLIC-ROUTE-01',
        edition: 'pro',
        licenseeName: '测试工程师',
        organization: '轨道监测中心',
        entitlements: ['ruiyan-geotech', 'ruijian-vision'],
        maxSeats: 5,
        issuedAt: '2026-01-01T00:00:00Z',
        expiresAt: '2029-01-01T00:00:00Z',
        keyId: 'rw-k1'
      },
      keys.privateKey
    )

    const imported = await reqJson(router, 'POST', '/v1/licensing/import', { envelope })
    expect(imported.status).toBe(200)
    expect(imported.json.status.edition).toBe('pro')
    expect(imported.json.status.activeEntitlements).toContain('ruijian-vision')

    const cleared = await reqJson(router, 'DELETE', '/v1/licensing/current')
    expect(cleared.status).toBe(200)
    expect(cleared.json.status.edition).toBe('community')

    const vision = await reqJson(router, 'POST', '/v1/engineering/vision/tunnel-defects/inspect', {
      sectionName: '路由测试区段',
      defects: buildDemoTunnelDefects('soft-clay-crossing')
    })
    expect(vision.status).toBe(200)
    expect(vision.json.inspection.totalDefects).toBe(5)
    expect(vision.json.inspection.overallSeverity).toBe('grade_4')
  })
})
