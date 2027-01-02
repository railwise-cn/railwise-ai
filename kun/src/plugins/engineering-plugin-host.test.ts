import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  canonicalizePluginJson,
  EngineeringPluginHost,
  EngineeringPluginHostError,
  signPluginFilesEd25519,
  verifyPluginFilesEd25519
} from './engineering-plugin-host.js'

function createTestKeypair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  }
}

describe('EngineeringPluginHost (Wave B · B1: 4-Endpoint Protocol + Ed25519 + .monitorpack)', () => {
  it('signs and verifies Ed25519 plugin bundles and rejects tampered files or untrusted keys', () => {
    const keys = createTestKeypair()
    const files = {
      'railwise.plugin.json': '{"pluginId":"ruiyan-geotech","version":"1.0.0"}',
      'engine.js': 'export const run = () => 42;'
    }
    const envelope = signPluginFilesEd25519(files, keys.privateKeyPem, {
      keyId: 'railwise-official-2026',
      signer: 'RailWise Engineering'
    })

    const verified = verifyPluginFilesEd25519(envelope, files, [
      { keyId: 'railwise-official-2026', publicKeyPem: keys.publicKeyPem, signer: 'RailWise Official' }
    ])
    expect(verified.status).toBe('verified')
    expect(verified.signer).toBe('RailWise Official')

    // Tampered file byte must fail closed
    const tampered = verifyPluginFilesEd25519(
      envelope,
      { ...files, 'engine.js': 'export const run = () => 99;' },
      [{ keyId: 'railwise-official-2026', publicKeyPem: keys.publicKeyPem }]
    )
    expect(tampered.status).toBe('invalid')
    expect(tampered.reason).toContain('SHA-256 mismatch')

    // Unknown key reports untrusted
    const untrusted = verifyPluginFilesEd25519(envelope, files, [])
    expect(untrusted.status).toBe('untrusted')
  })

  it('exercises all 4 bidirectional protocol endpoints (/health, /manifest, /invoke, /ui-events) for an in-process plugin', async () => {
    const keys = createTestKeypair()
    const host = new EngineeringPluginHost({
      inMemory: true,
      trustedKeys: [{ keyId: 'rw-key-1', publicKeyPem: keys.publicKeyPem, signer: 'RailWise Official' }]
    })

    const receivedHostEvents: string[] = []
    const manifest = {
      schemaVersion: 1 as const,
      protocolVersion: '1.0' as const,
      pluginId: 'ruiyan-geostrata-lite',
      name: 'RuiYan GeoStrata Lite',
      nameZh: '睿岩 · 地层与基坑反演插件',
      version: '1.0.0',
      publisher: 'RailWise Pro',
      descriptionZh: '地质柱状图解析与基坑围护结构伺服反演插件。',
      tier: 'commercial' as const,
      requiredEntitlement: 'ruiyan-geotech' as const,
      transport: 'in-process' as const,
      permissions: ['read-project', 'compute', 'emit-report-fields'] as ('read-project' | 'compute' | 'emit-report-fields')[],
      actions: [
        {
          actionId: 'compute_strata_profile',
          titleZh: '生成地层剖面与抗隆起参数',
          descriptionZh: '提取软土粘聚力与内摩擦角并输出溯源字段',
          risk: 'compute' as const,
          producesReportFields: true
        }
      ],
      modalContainer: {
        titleZh: '睿岩地层可视化工作窗',
        widthPx: 960,
        heightPx: 660,
        resizable: true,
        sandboxMode: 'native-dialog' as const
      },
      aiDisclaimerRequired: true
    }

    const signedFiles = { 'railwise.plugin.json': canonicalizePluginJson(manifest) }
    const sig = signPluginFilesEd25519(signedFiles, keys.privateKeyPem, { keyId: 'rw-key-1' })

    const reg = host.registerInProcessPlugin(
      {
        manifest,
        onInvoke: async (req) => ({
          output: { boreholeCount: 6, dominantLayer: '淤泥质粉质黏土', projectId: req.projectId ?? null },
          groundedFields: [
            {
              fieldKey: 'ruiyan_strata_cohesion',
              label: '软土加权粘聚力 c',
              computedValue: 14.5,
              unit: 'kPa',
              sourceKind: 'computation',
              sourceRef: 'plugin:ruiyan-geostrata-lite:borehole-weighted'
            }
          ],
          uiEvents: [{ kind: 'toast', payload: { message: '地层参数已同步至报告宿主' } }]
        }),
        onUiEvent: (event) => {
          receivedHostEvents.push(`${event.direction}:${event.kind}`)
        }
      },
      { signatureEnvelope: sig, signedFiles, requireVerifiedSignature: true }
    )
    expect(reg.signature.status).toBe('verified')

    // 1. /health
    const health = await host.checkHealth('ruiyan-geostrata-lite')
    expect(health.status).toBe('healthy')
    expect(health.protocolVersion).toBe('1.0')

    // 2. /manifest
    const loadedManifest = await host.getManifest('ruiyan-geostrata-lite')
    expect(loadedManifest.modalContainer?.sandboxMode).toBe('native-dialog')

    // 3. /invoke (returns grounded fields, mandatory AI disclaimer, and records plugin_to_host UI events)
    const inv = await host.invoke('ruiyan-geostrata-lite', {
      action: 'compute_strata_profile',
      projectId: 'proj_nb_01',
      payload: { boreholes: 6 }
    })
    expect(inv.ok).toBe(true)
    expect(inv.output.dominantLayer).toBe('淤泥质粉质黏土')
    expect(inv.groundedFields).toHaveLength(1)
    expect(inv.disclaimer).toContain('不替代注册岩土/测绘工程师')
    expect(inv.uiEvents?.[0]?.direction).toBe('plugin_to_host')

    // 4. /ui-events (bidirectional host_to_plugin)
    const evt = await host.dispatchUiEvent('ruiyan-geostrata-lite', {
      direction: 'host_to_plugin',
      kind: 'modal_open',
      payload: { projectId: 'proj_nb_01' }
    })
    expect(evt.direction).toBe('host_to_plugin')
    expect(receivedHostEvents).toEqual(['host_to_plugin:modal_open'])
    expect(host.listUiEvents('ruiyan-geostrata-lite')).toHaveLength(2)
  })

  it('rejects non-loopback http-local plugin URLs to prevent SSRF and calls loopback 4-endpoint plugins safely', async () => {
    const fetchMock = vi.fn(async (url: string | URL) => {
      const target = String(url)
      if (target.endsWith('/health')) {
        return new Response(JSON.stringify({ status: 'healthy', version: '1.2.0', uptimeMs: 1200 }), { status: 200 })
      }
      if (target.endsWith('/invoke')) {
        return new Response(JSON.stringify({ ok: true, output: { verified: true } }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    })

    const host = new EngineeringPluginHost({ inMemory: true, fetchFn: fetchMock as unknown as typeof fetch })
    const baseManifest = {
      schemaVersion: 1,
      pluginId: 'external-cad-bridge',
      name: 'External CAD Bridge',
      nameZh: '外部 CAD 桥接',
      version: '1.2.0',
      publisher: 'Partner',
      descriptionZh: '本地回环插件桥接',
      transport: 'http-local',
      actions: [{ actionId: 'ping', titleZh: '检测', descriptionZh: '连接测试' }]
    }

    expect(() =>
      host.registerLocalHttpPlugin({ ...baseManifest, baseUrl: 'https://evil.example.com/plugin' })
    ).toThrow(EngineeringPluginHostError)

    host.registerLocalHttpPlugin({ ...baseManifest, baseUrl: 'http://127.0.0.1:49812' })
    const health = await host.checkHealth('external-cad-bridge')
    expect(health.status).toBe('healthy')
    const inv = await host.invoke('external-cad-bridge', { action: 'ping' })
    expect(inv.ok).toBe(true)
    expect(inv.output.verified).toBe(true)
  })

  it('installs, hot-swaps, toggles, persists, and resolves thresholds from Ed25519-signed .monitorpack bundles', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rw-monitorpack-test-'))
    try {
      const keys = createTestKeypair()
      const host = new EngineeringPluginHost({
        dataDir: dir,
        trustedKeys: [{ keyId: 'metro-key', publicKeyPem: keys.publicKeyPem, signer: '宁波轨交' }]
      })

      const v1 = {
        schemaVersion: 1 as const,
        format: 'monitorpack' as const,
        packId: 'ningbo-metro-pit-pack',
        name: '宁波地铁保护区基坑监测扩展包',
        version: '1.0.0',
        domain: 'metro-protection' as const,
        regionTag: '宁波市',
        compatibleLegacyFormat: 'geolibre-monitorpack' as const,
        thresholdRules: [
          {
            itemKey: 'track_settlement',
            labelZh: '道床竖向沉降',
            unit: 'mm',
            yellow: 6,
            orange: 8,
            red: 10,
            rateLimitPerDay: 1.5,
            standardCode: 'DB33/T 1139-2017'
          }
        ],
        reportTemplateIds: ['crossing-4h-express'],
        skillIds: ['di-bao-monitoring']
      }
      const filesV1 = { 'monitorpack.json': canonicalizePluginJson(v1) }
      const sigV1 = signPluginFilesEd25519(filesV1, keys.privateKeyPem, { keyId: 'metro-key' })

      const res1 = host.installMonitorPack({
        manifest: v1,
        files: filesV1,
        signature: sigV1,
        requireVerifiedSignature: true
      })
      expect(res1.hotSwapped).toBe(false)
      expect(res1.record.signature.status).toBe('verified')
      expect(host.resolveEffectiveThresholds('metro-protection')).toHaveLength(1)

      // Toggle off -> thresholds immediately excluded
      host.toggleMonitorPack('ningbo-metro-pit-pack', false)
      expect(host.resolveEffectiveThresholds('metro-protection')).toHaveLength(0)
      host.toggleMonitorPack('ningbo-metro-pit-pack', true)

      // Hot-swap v1.1.0 with same packId -> zero duplicates
      const v2 = { ...v1, version: '1.1.0' }
      const filesV2 = { 'monitorpack.json': canonicalizePluginJson(v2) }
      const sigV2 = signPluginFilesEd25519(filesV2, keys.privateKeyPem, { keyId: 'metro-key' })
      const res2 = host.installMonitorPack({
        manifest: v2,
        files: filesV2,
        signature: sigV2,
        requireVerifiedSignature: true
      })
      expect(res2.hotSwapped).toBe(true)
      expect(res2.previousVersion).toBe('1.0.0')
      expect(host.listMonitorPacks()).toHaveLength(1)

      // Reload from disk -> persisted cleanly
      const reloaded = new EngineeringPluginHost({ dataDir: dir })
      expect(reloaded.listMonitorPacks()[0]?.manifest.version).toBe('1.1.0')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
