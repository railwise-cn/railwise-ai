import { describe, expect, it } from 'vitest'
import { Router } from '../router.js'
import { registerEngineeringReportHostRoutes } from './engineering-report-host.js'
import { EngineeringReportHost } from '../../delivery/engineering-report-host.js'
import type { ServerRuntime } from './server-runtime.js'

function createTestRouter(): Router {
  const router = new Router()
  const host = new EngineeringReportHost({ inMemory: true })
  const runtime = {
    runtimeToken: 'test-token',
    insecure: false,
    engineeringReportHost: host
  } as unknown as ServerRuntime
  registerEngineeringReportHostRoutes(router, runtime)
  return router
}

function authed(method: string, path: string, body?: unknown): Request {
  return new Request(`http://127.0.0.1${path}`, {
    method,
    headers: {
      authorization: 'Bearer test-token',
      ...(body !== undefined ? { 'content-type': 'application/json' } : {})
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  })
}

async function dispatch(router: Router, request: Request): Promise<{ status: number; json: <T>() => Promise<T> }> {
  const url = new URL(request.url)
  const matched = router.match(request.method, url.pathname)
  if (!matched) {
    return { status: 404, json: async <T>() => ({ error: 'Not Found' }) as T }
  }
  const out = await matched.handler(request, { params: matched.params })
  if (out instanceof Response) {
    return { status: out.status, json: async <T>() => (await out.json()) as T }
  }
  return {
    status: out.status,
    json: async <T>() => (typeof out.body === 'string' ? JSON.parse(out.body) : out.body) as T
  }
}

describe('engineering-report-host HTTP routes', () => {
  it('supports guardrails check, report lifecycle, and conflict resolution over REST', async () => {
    const router = createTestRouter()

    // 1. Stateless guardrail check rejects lazy & superseded citations
    const checkRes = await dispatch(
      router,
      authed('POST', '/v1/engineering/reports/guardrails/check', {
        narrativeMarkdown: '依据 GB 50026-2007，现场巡视待补充。'
      })
    )
    expect(checkRes.status).toBe(200)
    const checkJson = (await checkRes.json()) as { report: { passed: boolean; blockingCount: number } }
    expect(checkJson.report.passed).toBe(false)
    expect(checkJson.report.blockingCount).toBe(2)

    // 2. Create report host
    const createRes = await dispatch(
      router,
      authed('POST', '/v1/engineering/reports/host', {
        projectId: 'proj_http_01',
        title: '深基坑监测周报',
        groundedFields: [
          {
            fieldKey: 'max_settlement',
            label: '最大累计沉降',
            unit: 'mm',
            computedValue: -9.6,
            sourceKind: 'computation',
            sourceRef: 'analysis:ana_http_1'
          }
        ]
      })
    )
    expect(createRes.status).toBe(201)
    const { report: created } = (await createRes.json()) as {
      report: { reportId: string; revision: number; status: string }
    }
    expect(created.status).toBe('draft')

    // 3. Submit narrative with numeric conflict
    const subRes = await dispatch(
      router,
      authed('POST', `/v1/engineering/reports/host/${created.reportId}/submit-narrative`, {
        expectedRevision: created.revision,
        narrativeMarkdown: '依据 JGJ 120-2012，本期最大累计沉降为 -14.2 mm。'
      })
    )
    expect(subRes.status).toBe(200)
    const subJson = (await subRes.json()) as {
      accepted: boolean
      state: { revision: number; status: string }
      openConflicts: Array<{ id: string }>
    }
    expect(subJson.accepted).toBe(false)
    expect(subJson.state.status).toBe('conflict_pending')
    expect(subJson.openConflicts).toHaveLength(1)

    // 4. Resolve conflict by picking computed value
    const resConflict = await dispatch(
      router,
      authed(
        'POST',
        `/v1/engineering/reports/host/${created.reportId}/conflicts/${subJson.openConflicts[0]!.id}/resolve`,
        {
          expectedRevision: subJson.state.revision,
          choice: 'computed'
        }
      )
    )
    expect(resConflict.status).toBe(200)
    const resolvedJson = (await resConflict.json()) as {
      report: { status: string; narrativeMarkdown: string; revision: number }
    }
    expect(resolvedJson.report.status).toBe('guarded')
    expect(resolvedJson.report.narrativeMarkdown).toContain('-9.6 mm')

    // 5. Run isolated independent review ("编审分离") via REST
    const reviewRes = await dispatch(
      router,
      authed('POST', `/v1/engineering/reports/host/${created.reportId}/isolated-review`, {
        expectedRevision: resolvedJson.report.revision,
        useLlm: false
      })
    )
    expect(reviewRes.status).toBe(200)
    const reviewJson = (await reviewRes.json()) as {
      report: { status: string }
      review: { isolatedContextVerified: boolean; disclaimer: string }
      authorThreadHistoryIncluded: boolean
    }
    expect(reviewJson.authorThreadHistoryIncluded).toBe(false)
    expect(reviewJson.review.isolatedContextVerified).toBe(true)
    expect(reviewJson.review.disclaimer).toContain('不替代')
    expect(reviewJson.report.status).toBe('reviewed')

    // 6. Evaluate pre-execution confirmation gate via REST
    const gateRes = await dispatch(
      router,
      authed('POST', '/v1/engineering/plans/confirmation-gate', {
        planId: 'plan_rest_1',
        planRevision: 1,
        goal: '批量平差并导出报告',
        batchScope: 'multi_agent_team',
        steps: [
          { id: 's1', title: '执行平差', tool: 'control_network', risk: 'write' },
          { id: 's2', title: '导出报告', tool: 'report_export', risk: 'export' }
        ]
      })
    )
    expect(gateRes.status).toBe(200)
    const gateJson = (await gateRes.json()) as {
      gate: { impactLevel: string; requiresConfirmation: boolean; highImpactSteps: unknown[] }
    }
    expect(gateJson.gate.impactLevel).toBe('high')
    expect(gateJson.gate.requiresConfirmation).toBe(true)
    expect(gateJson.gate.highImpactSteps).toHaveLength(2)
  })
})
