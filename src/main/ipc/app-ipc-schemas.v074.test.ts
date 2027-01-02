import { describe, expect, it } from 'vitest'
import {
  localKnowledgeDeletePayloadSchema,
  localKnowledgeDocChunksPayloadSchema,
  localKnowledgeImportFilesPayloadSchema,
  localKnowledgeListPayloadSchema,
  localKnowledgePageImagePayloadSchema,
  localKnowledgePickImportPayloadSchema,
  localKnowledgeSearchPayloadSchema,
  localKnowledgeUpdateMetaPayloadSchema,
  orgPackDeletePayloadSchema,
  orgPackExportPayloadSchema,
  orgPackImportPayloadSchema,
  orgPackListPayloadSchema,
  orgPackTogglePayloadSchema,
  runtimeRequestPayloadSchema
} from './app-ipc-schemas'

describe('v0.7.4 local knowledge IPC schemas', () => {
  it('accepts valid local knowledge payloads', () => {
    expect(localKnowledgeListPayloadSchema.parse({})).toEqual({})
    expect(
      localKnowledgeListPayloadSchema.parse({
        layer: 'local_project',
        projectId: 'proj-1',
        authorityTier: 'district'
      })
    ).toEqual({
      layer: 'local_project',
      projectId: 'proj-1',
      authorityTier: 'district'
    })

    expect(
      localKnowledgePickImportPayloadSchema.parse({
        layer: 'local_personal',
        allowFolders: true,
        authorityTier: 'municipal',
        regionTag: '宁波市'
      })
    ).toMatchObject({ layer: 'local_personal', allowFolders: true })

    expect(
      localKnowledgeImportFilesPayloadSchema.parse({
        paths: ['/tmp/spec.pdf'],
        layer: 'local_project',
        projectId: 'proj-1'
      })
    ).toMatchObject({ paths: ['/tmp/spec.pdf'] })

    expect(
      localKnowledgeUpdateMetaPayloadSchema.parse({
        docId: 'lk_123',
        authorityTier: 'district',
        regionTag: '宁波市鄞州区',
        standardCode: null
      })
    ).toMatchObject({ docId: 'lk_123', standardCode: null })

    expect(localKnowledgeDeletePayloadSchema.parse({ docId: 'lk_123' })).toEqual({ docId: 'lk_123' })

    expect(
      localKnowledgeSearchPayloadSchema.parse({
        query: '基坑隆起',
        projectRegion: '上海市',
        limit: 12
      })
    ).toMatchObject({ query: '基坑隆起', limit: 12 })

    expect(
      localKnowledgeDocChunksPayloadSchema.parse({
        docId: 'lk_123',
        pageNumber: 3,
        limit: 20,
        offset: 0
      })
    ).toMatchObject({ docId: 'lk_123', pageNumber: 3 })

    expect(
      localKnowledgePageImagePayloadSchema.parse({
        docId: 'lk_123',
        pageNumber: 2,
        scale: 1.5
      })
    ).toMatchObject({ docId: 'lk_123', pageNumber: 2, scale: 1.5 })
  })

  it('rejects out-of-range scales, empty queries, and unknown fields', () => {
    expect(() =>
      localKnowledgePageImagePayloadSchema.parse({ docId: 'lk_123', pageNumber: 0 })
    ).toThrow()
    expect(() =>
      localKnowledgePageImagePayloadSchema.parse({ docId: 'lk_123', pageNumber: 1, scale: 5 })
    ).toThrow()
    expect(() =>
      localKnowledgeSearchPayloadSchema.parse({ query: '   ' })
    ).toThrow()
    expect(() =>
      localKnowledgeImportFilesPayloadSchema.parse({ paths: [], layer: 'local_personal' })
    ).toThrow()
    expect(() =>
      localKnowledgeListPayloadSchema.parse({ layer: 'local_personal', extra: true })
    ).toThrow()
  })

  it('validates Wave A M2 .rwkb org pack IPC schemas and org_pack layer filter', () => {
    expect(localKnowledgeListPayloadSchema.parse({ layer: 'org_pack' })).toEqual({ layer: 'org_pack' })
    expect(localKnowledgeSearchPayloadSchema.parse({ query: '承压水突涌', layer: 'org_pack' })).toMatchObject({
      query: '承压水突涌',
      layer: 'org_pack'
    })
    expect(orgPackListPayloadSchema.parse({})).toEqual({})
    expect(orgPackImportPayloadSchema.parse({ archivePath: '/tmp/pack.rwkb', projectId: 'proj-1' })).toEqual({
      archivePath: '/tmp/pack.rwkb',
      projectId: 'proj-1'
    })
    expect(orgPackTogglePayloadSchema.parse({ packId: 'ningbo-metro-2026', enabled: false })).toEqual({
      packId: 'ningbo-metro-2026',
      enabled: false
    })
    expect(orgPackDeletePayloadSchema.parse({ packId: 'ningbo-metro-2026' })).toEqual({
      packId: 'ningbo-metro-2026'
    })
    expect(
      orgPackExportPayloadSchema.parse({
        packId: 'ningbo-metro-2026',
        name: '宁波轨交地保规范包',
        version: '2026.2',
        defaultAuthorityTier: 'municipal',
        regionTag: '宁波市',
        docIds: ['lk_1'],
        outputPath: '/tmp/out.rwkb'
      })
    ).toMatchObject({ packId: 'ningbo-metro-2026', docIds: ['lk_1'] })

    expect(() => orgPackExportPayloadSchema.parse({ packId: 'p1', name: 'n', version: '1', docIds: [], outputPath: '/tmp/a.rwkb' })).toThrow()
    expect(() => orgPackTogglePayloadSchema.parse({ packId: 'p1', enabled: 'yes' })).toThrow()
    expect(() => orgPackImportPayloadSchema.parse({ archivePath: '   ' })).toThrow()
  })

  it('allowlists all Wave A M3/M4/M6 engineering report host, isolated review, confirmation gate, and geotech mechanics runtime routes', () => {
    const allowed: Array<{ path: string; method: 'GET' | 'POST'; body?: string }> = [
      { path: '/v1/engineering/reports/guardrails/check', method: 'POST', body: '{}' },
      { path: '/v1/engineering/reports/host?projectId=proj-1', method: 'GET' },
      { path: '/v1/engineering/reports/host', method: 'POST', body: '{}' },
      { path: '/v1/engineering/reports/host/rep_1', method: 'GET' },
      { path: '/v1/engineering/reports/host/rep_1/grounded-fields', method: 'POST', body: '{}' },
      { path: '/v1/engineering/reports/host/rep_1/submit-narrative', method: 'POST', body: '{}' },
      { path: '/v1/engineering/reports/host/rep_1/conflicts/cnf_1/resolve', method: 'POST', body: '{}' },
      { path: '/v1/engineering/reports/host/rep_1/request-review', method: 'POST', body: '{}' },
      { path: '/v1/engineering/reports/host/rep_1/isolated-review', method: 'POST', body: '{}' },
      { path: '/v1/engineering/reports/host/rep_1/finalize', method: 'POST', body: '{}' },
      { path: '/v1/engineering/plans/confirmation-gate', method: 'POST', body: '{}' },
      { path: '/v1/engineering/monitoring/v070/geotech/shield-settlement', method: 'POST', body: '{}' },
      { path: '/v1/engineering/monitoring/v070/geotech/pit-m-method', method: 'POST', body: '{}' },
      { path: '/v1/engineering/monitoring/v070/geotech/pit-base-stability', method: 'POST', body: '{}' },
      { path: '/v1/engineering/monitoring/v070/geotech/slope-stability', method: 'POST', body: '{}' }
    ]
    for (const req of allowed) {
      expect(runtimeRequestPayloadSchema.parse(req)).toMatchObject({ path: req.path, method: req.method })
    }
    expect(() =>
      runtimeRequestPayloadSchema.parse({ path: '/v1/engineering/reports/host/rep_1/isolated-review', method: 'DELETE' })
    ).toThrow()
  })

  it('allowlists all Wave B1 engineering plugin 4-endpoint protocol and .monitorpack runtime routes', () => {
    const allowed: Array<{ path: string; method: 'GET' | 'POST' | 'DELETE'; body?: string }> = [
      { path: '/v1/engineering/plugins', method: 'GET' },
      { path: '/v1/engineering/plugins/register', method: 'POST', body: '{}' },
      { path: '/v1/engineering/plugins/ruiyan-geotech/health', method: 'GET' },
      { path: '/v1/engineering/plugins/ruiyan-geotech/manifest', method: 'GET' },
      { path: '/v1/engineering/plugins/ruiyan-geotech/invoke', method: 'POST', body: '{}' },
      { path: '/v1/engineering/plugins/ruiyan-geotech/ui-events', method: 'GET' },
      { path: '/v1/engineering/plugins/ruiyan-geotech/ui-events', method: 'POST', body: '{}' },
      { path: '/v1/engineering/monitorpacks?domain=metro-protection', method: 'GET' },
      { path: '/v1/engineering/monitorpacks/install', method: 'POST', body: '{}' },
      { path: '/v1/engineering/monitorpacks/ningbo-pit/toggle', method: 'POST', body: '{}' },
      { path: '/v1/engineering/monitorpacks/ningbo-pit', method: 'DELETE' }
    ]
    for (const req of allowed) {
      expect(runtimeRequestPayloadSchema.parse(req)).toMatchObject({ path: req.path, method: req.method })
    }
    expect(() =>
      runtimeRequestPayloadSchema.parse({ path: '/v1/engineering/plugins/ruiyan-geotech/invoke', method: 'DELETE' })
    ).toThrow()
  })

  it('allowlists all Wave B2 railwise-cad safe CAD MCP runtime routes', () => {
    const allowed: Array<{ path: string; method: 'GET' | 'POST'; body?: string }> = [
      { path: '/v1/engineering/cad/standard-nodes', method: 'GET' },
      { path: '/v1/engineering/cad/plan', method: 'POST', body: '{}' },
      { path: '/v1/engineering/cad/apply', method: 'POST', body: '{}' },
      { path: '/v1/engineering/cad/undo-groups', method: 'GET' },
      { path: '/v1/engineering/cad/undo-groups/RW_UNDO_20270102_ABC123/rollback', method: 'POST', body: '{}' }
    ]
    for (const req of allowed) {
      expect(runtimeRequestPayloadSchema.parse(req)).toMatchObject({ path: req.path, method: req.method })
    }
    expect(() =>
      runtimeRequestPayloadSchema.parse({ path: '/v1/engineering/cad/apply', method: 'GET' })
    ).toThrow()
  })

  it('allowlists all Wave B3 Open Core .rwlic licensing and RuiJian tunnel vision runtime routes', () => {
    const allowed: Array<{ path: string; method: 'GET' | 'POST' | 'DELETE'; body?: string }> = [
      { path: '/v1/licensing/status', method: 'GET' },
      { path: '/v1/licensing/import', method: 'POST', body: '{}' },
      { path: '/v1/licensing/current', method: 'DELETE' },
      { path: '/v1/engineering/vision/tunnel-defects/inspect', method: 'POST', body: '{}' }
    ]
    for (const req of allowed) {
      expect(runtimeRequestPayloadSchema.parse(req)).toMatchObject({ path: req.path, method: req.method })
    }
    expect(() =>
      runtimeRequestPayloadSchema.parse({ path: '/v1/licensing/import', method: 'GET' })
    ).toThrow()
  })
})
