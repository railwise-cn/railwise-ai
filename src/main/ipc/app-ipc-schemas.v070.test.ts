import { describe, expect, it } from 'vitest'
import { runtimeRequestPayloadSchema } from './app-ipc-schemas'

describe('v0.7.0 engineering runtime:request IPC allowlist', () => {
  const postPaths = [
    '/v1/engineering/adjustment/dia',
    '/v1/engineering/adjustment/gnss-3d',
    '/v1/engineering/adjustment/sparse-benchmark',
    '/v1/engineering/field-calc/polar-stakeout',
    '/v1/engineering/field-calc/alignment-forward',
    '/v1/engineering/field-calc/alignment-inverse',
    '/v1/engineering/field-calc/alignment-landxml',
    '/v1/engineering/field-calc/shield-attitude',
    '/v1/engineering/field-calc/section-overbreak',
    '/v1/engineering/field-calc/geotech-check',
    '/v1/engineering/coordinate-workbench/fit',
    '/v1/engineering/coordinate-workbench/transform',
    '/v1/engineering/coordinate-workbench/height-fit',
    '/v1/engineering/coordinate-workbench/gauss-reduction',
    '/v1/engineering/interop/export-cass-dat',
    '/v1/engineering/interop/export-cosa-in3',
    '/v1/engineering/monitoring/v070/signal-process',
    '/v1/engineering/monitoring/v070/forecast',
    '/v1/engineering/monitoring/v070/datum-stability',
    '/v1/engineering/monitoring/v070/profile-peck',
    '/v1/engineering/monitoring/v070/clearance-tqi',
    '/v1/engineering/monitoring/v070/alarms/evaluate',
    '/v1/engineering/monitoring/v070/alarms/alm-001/acknowledge',
    '/v1/engineering/monitoring/v070/alarms/alm-001/clearance/verify',
    '/v1/engineering/monitoring/v070/alarms/alm-001/clearance/request',
    '/v1/engineering/monitoring/v070/alarms/alm-001/clearance/confirm',
    '/v1/engineering/monitoring/v070/crossing-express',
    '/v1/engineering/monitoring/v070/special-reports'
  ]

  it('allows all v0.7.0 survey and monitoring POST endpoints', () => {
    for (const path of postPaths) {
      const parsed = runtimeRequestPayloadSchema.safeParse({ path, method: 'POST', body: '{}' })
      expect(parsed.success, `Expected POST ${path} to be allowed`).toBe(true)
    }
  })

  it('allows v0.7.0 GET alarms (with filters) and special-reports catalog while rejecting disallowed methods', () => {
    expect(
      runtimeRequestPayloadSchema.safeParse({
        path: '/v1/engineering/monitoring/v070/alarms?projectId=p1&state=triggered&severity=red',
        method: 'GET'
      }).success
    ).toBe(true)
    expect(
      runtimeRequestPayloadSchema.safeParse({
        path: '/v1/engineering/monitoring/v070/special-reports/catalog',
        method: 'GET'
      }).success
    ).toBe(true)
    expect(
      runtimeRequestPayloadSchema.safeParse({
        path: '/v1/engineering/adjustment/dia',
        method: 'DELETE'
      }).success
    ).toBe(false)
  })
})
