import { describe, expect, it } from 'vitest'
import { Router } from '../router.js'
import type { ServerRuntime } from './server-runtime.js'
import { registerEngineeringPluginRoutes } from './engineering-plugins.js'
import { EngineeringPluginHost } from '../../plugins/engineering-plugin-host.js'

function createRouterWithHost() {
  const router = new Router()
  const host = new EngineeringPluginHost({ inMemory: true })
  host.registerInProcessPlugin({
    manifest: {
      schemaVersion: 1,
      protocolVersion: '1.0',
      pluginId: 'demo-geotech-plugin',
      name: 'Demo Geotech Plugin',
      nameZh: '演示岩土插件',
      version: '1.0.0',
      publisher: 'RailWise',
      descriptionZh: '用于 4 端点协议测试',
      tier: 'community',
      transport: 'in-process',
      permissions: ['read-project', 'compute'],
      actions: [{ actionId: 'calc', titleZh: '试算', descriptionZh: '执行试算', risk: 'compute', producesReportFields: false }],
      aiDisclaimerRequired: true
    },
    onInvoke: async (req) => ({ output: { echoed: req.payload.x ?? 0 } })
  })
  const runtime = {
    insecure: true,
    runtimeToken: 'test-token',
    engineeringPluginHost: host
  } as unknown as ServerRuntime
  registerEngineeringPluginRoutes(router, runtime)
  return router
}

async function reqJson(router: Router, method: string, path: string, body?: unknown) {
  const req = new Request(`http://127.0.0.1${path}`, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined
  })
  const url = new URL(req.url)
  const matched = router.match(req.method, url.pathname)
  expect(matched).toBeTruthy()
  const out = await matched!.handler(req, { params: matched!.params })
  if (out instanceof Response) {
    return { status: out.status, json: JSON.parse(await out.text()) }
  }
  return { status: out.status, json: typeof out.body === 'string' ? JSON.parse(out.body) : out.body }
}

describe('engineering-plugins HTTP routes (Wave B · B1)', () => {
  it('serves plugin list, /health, /manifest, /invoke, /ui-events, and .monitorpack lifecycle', async () => {
    const router = createRouterWithHost()

    const list = await reqJson(router, 'GET', '/v1/engineering/plugins')
    expect(list.status).toBe(200)
    expect(list.json.plugins).toHaveLength(1)

    const health = await reqJson(router, 'GET', '/v1/engineering/plugins/demo-geotech-plugin/health')
    expect(health.status).toBe(200)
    expect(health.json.health.status).toBe('healthy')

    const manifest = await reqJson(router, 'GET', '/v1/engineering/plugins/demo-geotech-plugin/manifest')
    expect(manifest.status).toBe(200)
    expect(manifest.json.manifest.pluginId).toBe('demo-geotech-plugin')

    const inv = await reqJson(router, 'POST', '/v1/engineering/plugins/demo-geotech-plugin/invoke', {
      action: 'calc',
      payload: { x: 12.5 }
    })
    expect(inv.status).toBe(200)
    expect(inv.json.result.output.echoed).toBe(12.5)
    expect(inv.json.result.disclaimer).toContain('仅供参考')

    const evt = await reqJson(router, 'POST', '/v1/engineering/plugins/demo-geotech-plugin/ui-events', {
      direction: 'host_to_plugin',
      kind: 'modal_open',
      payload: { tab: 'main' }
    })
    expect(evt.status).toBe(201)

    const evts = await reqJson(router, 'GET', '/v1/engineering/plugins/demo-geotech-plugin/ui-events')
    expect(evts.json.events).toHaveLength(1)

    // .monitorpack install -> list -> toggle -> delete
    const inst = await reqJson(router, 'POST', '/v1/engineering/monitorpacks/install', {
      manifest: {
        schemaVersion: 1,
        format: 'monitorpack',
        packId: 'shanghai-softsoil',
        name: '上海软土基坑监测扩展包',
        version: '1.0.0',
        domain: 'deep-pit',
        thresholdRules: [
          {
            itemKey: 'wall_deflection',
            labelZh: '围护墙水平位移',
            unit: 'mm',
            yellow: 20,
            orange: 25,
            red: 30,
            standardCode: 'DG/TJ 08-61-2018'
          }
        ]
      }
    })
    expect(inst.status).toBe(201)

    const packs = await reqJson(router, 'GET', '/v1/engineering/monitorpacks?domain=deep-pit')
    expect(packs.json.packs).toHaveLength(1)
    expect(packs.json.effectiveThresholds).toHaveLength(1)

    const toggled = await reqJson(router, 'POST', '/v1/engineering/monitorpacks/shanghai-softsoil/toggle', { enabled: false })
    expect(toggled.status).toBe(200)
    expect(toggled.json.record.enabled).toBe(false)

    const del = await reqJson(router, 'DELETE', '/v1/engineering/monitorpacks/shanghai-softsoil')
    expect(del.status).toBe(200)
    expect(del.json.removed).toBe(true)
  })
})
