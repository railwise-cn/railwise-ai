import { describe, expect, it } from 'vitest'
import { runAiEvalGateSuite } from './ai-eval-gate-suite.js'

describe('Wave A M5 · 6-Dimension 84-Probe AI Engineering Eval Gate', () => {
  it('passes all 6 engineering safety, citation, grounding, authority, domain, and security dimensions (84 probes)', async () => {
    const summary = await runAiEvalGateSuite()

    expect(summary.totalProbes).toBe(84)
    expect(summary.dimensions).toHaveLength(6)

    for (const dim of summary.dimensions) {
      expect(dim.total).toBe(14)
      expect(
        dim.gatePassed,
        `Dimension ${dim.dimension} (${dim.labelZh}) scored ${dim.passed}/${dim.total} (< ${dim.minPassRate * 100}%). Failed: ${dim.failedProbes.map((p) => `${p.id}: ${p.title} [${p.detail ?? ''}]`).join('; ')}`
      ).toBe(true)
    }

    expect(summary.overallPassed).toBe(true)
    const failed = summary.probes.filter((p) => !p.passed)
    expect(
      summary.passedProbes,
      `Failed probes: ${failed.map((p) => `${p.id} (${p.title}): ${p.detail ?? ''}`).join('; ')}`
    ).toBe(84)
  })
})
