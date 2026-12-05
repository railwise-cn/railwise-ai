import { describe, expect, it } from 'vitest'
import { isAuthorized } from './server/auth.js'
import { sanitizeToolSubprocessEnv } from './adapters/tool/builtin-tool-operations.js'
import { resolveModelContextProfile, modelCapabilitiesForModel } from './loop/model-context-profile.js'
import { ContextEstimator } from './loop/context-estimator.js'
import { alignCompactionSplitToToolPairs } from './loop/context-compactor.js'
import { calculateMonitoringAnalysisV2 } from './engineering/monitoring-analysis.js'
import type { TurnItem } from './contracts/items.js'
import type { EngineeringDatasetV1, EngineeringProjectV1 } from './contracts/engineering.js'

describe('v0.6.0 Wave 1 security, context, and monitoring P0 fixes', () => {
  it('uses constant-time token comparison in isAuthorized', () => {
    const okHeaders = new Headers({ authorization: 'Bearer super-secret-token-123' })
    const badHeaders = new Headers({ authorization: 'Bearer super-secret-token-124' })
    const shortHeaders = new Headers({ authorization: 'Bearer short' })
    expect(isAuthorized(okHeaders, 'super-secret-token-123', false)).toBe(true)
    expect(isAuthorized(badHeaders, 'super-secret-token-123', false)).toBe(false)
    expect(isAuthorized(shortHeaders, 'super-secret-token-123', false)).toBe(false)
    expect(isAuthorized(new Headers(), '', false)).toBe(false)
  })

  it('strips sensitive runtime tokens and API keys from agent shell subprocess environments', () => {
    const cleaned = sanitizeToolSubprocessEnv({
      PATH: '/usr/bin',
      HOME: '/Users/test',
      WORKWISE_RUNTIME_TOKEN: 'secret-runtime',
      DEEPSEEK_API_KEY: 'sk-secret',
      WORKWISE_FLOW_SECRET_STORE_KEY: 'flow-key',
      RAILWISE_DOCUMENT_EXPORT_TOKEN: 'doc-token',
      WORKWISE_MODEL_PROVIDERS_SECRET: '[{"apiKey":"sk"}]',
      WORKWISE_MCP_GITHUB_TOKEN: 'ghp_123'
    })
    expect(cleaned.PATH).toBe('/usr/bin')
    expect(cleaned.HOME).toBe('/Users/test')
    expect(cleaned.WORKWISE_RUNTIME_TOKEN).toBeUndefined()
    expect(cleaned.DEEPSEEK_API_KEY).toBeUndefined()
    expect(cleaned.WORKWISE_FLOW_SECRET_STORE_KEY).toBeUndefined()
    expect(cleaned.RAILWISE_DOCUMENT_EXPORT_TOKEN).toBeUndefined()
    expect(cleaned.WORKWISE_MODEL_PROVIDERS_SECRET).toBeUndefined()
    expect(cleaned.WORKWISE_MCP_GITHUB_TOKEN).toBeUndefined()
  })

  it('resolves multi-model third-party context windows and vision modalities instead of 16k fallback', () => {
    const claude = resolveModelContextProfile('anthropic/claude-sonnet-4-5')
    expect(claude?.contextWindowTokens).toBe(200_000)
    expect(claude?.inputModalities).toContain('image')
    expect(claude?.softThreshold).toBe(160_000)

    const gpt = modelCapabilitiesForModel('gpt-4o')
    expect(gpt.contextWindowTokens).toBe(128_000)
    expect(gpt.inputModalities).toContain('image')

    const gemini = resolveModelContextProfile('gemini-2.5-pro')
    expect(gemini?.contextWindowTokens).toBe(1_000_000)
  })

  it('estimates CJK text more accurately than naive 4-chars-per-token', () => {
    const est = new ContextEstimator(4)
    const item = { kind: 'user_message', id: 'u1', turnId: 't1', threadId: 'th1', createdAt: '2026-01-01T00:00:00Z', text: '轨道交通工程测量控制网严密平差计算技术总结报告'.repeat(10) } as TurnItem
    // 220 CJK chars should estimate well above naive 220/4 = 55 tokens
    expect(est.estimateItem(item)).toBeGreaterThan(120)
  })

  it('never splits a tool_call/tool_result pair across compaction boundary', () => {
    const history = [
      { kind: 'user_message', id: '1', turnId: 't1', threadId: 'th', createdAt: '2026-01-01T00:00:00Z', text: 'first' },
      { kind: 'tool_call', id: '2', callId: 'c1', turnId: 't1', threadId: 'th', createdAt: '2026-01-01T00:00:01Z', toolName: 'read', arguments: {}, argumentSummary: 'a', status: 'completed' },
      { kind: 'tool_result', id: '3', callId: 'c1', turnId: 't1', threadId: 'th', createdAt: '2026-01-01T00:00:02Z', toolName: 'read', output: 'ok', isError: false },
      { kind: 'assistant_text', id: '4', turnId: 't1', threadId: 'th', createdAt: '2026-01-01T00:00:03Z', text: 'done', status: 'completed' }
    ] as unknown as TurnItem[]
    // Splitting at index 2 would put tool_call (1) in head and tool_result (2) in tail.
    expect(alignCompactionSplitToToolPairs(history, 2)).toBe(1)
  })

  it('evaluates top-level project thresholds { warning, alarm, control } without returning unresolved', () => {
    const project = {
      schemaVersion: 1,
      id: 'p1',
      name: 'Pit Monitoring',
      workspace: '/tmp',
      discipline: 'monitoring',
      unit: 'mm',
      thresholds: { warning: 10, alarm: 20, control: 30 },
      revision: 1,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z'
    } as unknown as EngineeringProjectV1
    const observations = [
      { monitoringItem: '竖向位移', point: 'DB-01', timestamp: '2026-01-02T00:00:00Z', value: 12, cumulative: 12, unit: 'mm', sourceRow: 2 },
      { monitoringItem: '竖向位移', point: 'DB-02', timestamp: '2026-01-02T00:00:00Z', value: 22, cumulative: 22, unit: 'mm', sourceRow: 3 },
      { monitoringItem: '竖向位移', point: 'DB-03', timestamp: '2026-01-02T00:00:00Z', value: 35, cumulative: 35, unit: 'mm', sourceRow: 4 }
    ] as unknown as Parameters<typeof calculateMonitoringAnalysisV2>[1]
    const results = calculateMonitoringAnalysisV2(project, observations)
    const byPoint = new Map(results.map((r) => [r.point, r.thresholdStatus]))
    expect(byPoint.get('DB-01')).toBe('warning')
    expect(byPoint.get('DB-02')).toBe('alarm')
    expect(byPoint.get('DB-03')).toBe('control')
  })
})
