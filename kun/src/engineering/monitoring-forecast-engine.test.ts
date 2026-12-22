import { describe, expect, it } from 'vitest'
import { runMultiModelForecast } from './monitoring-forecast-engine.js'

describe('monitoring-forecast-engine (Bidirectional 7-Model Forecasting, GM(1,1) C/P Grade & Countdown)', () => {
  it('fits all 7 models on negative settlement (下沉) series, auto-selects best via CV, and computes 7/15/30d forecasts + countdown', () => {
    // True asymptotic negative settlement: S(t) = -22 * (1 - exp(-0.025 * t))
    const days = Array.from({ length: 16 }, (_, i) => i * 5)
    const samples = days.map((day) => ({
      day,
      value: -22 * (1 - Math.exp(-0.025 * day))
    }))

    const result = runMultiModelForecast({
      pointId: 'DBC-01',
      samples,
      horizonsDays: [7, 15, 30],
      thresholds: { yellow: 15, orange: 18, red: 20 }
    })

    expect(result.direction).toBe('settlement')
    expect(result.models).toHaveLength(7)
    expect(result.models.map((m) => m.modelId)).toEqual([
      'gm11',
      'grey-verhulst',
      'asaoka',
      'hyperbolic',
      'exponential',
      'logistic-gompertz',
      'damped-holt-winters'
    ])

    // Selected model should have strong accuracy and negative predictions continuing toward -22mm
    expect(result.selectedModel.rSquared).toBeGreaterThan(0.98)
    expect(result.selectedModel.holdoutRmse).toBeLessThan(0.6)
    expect(result.horizonSummary).toHaveLength(3)
    const h30 = result.horizonSummary.find((h) => h.horizonDays === 30)!
    expect(h30.predicted).toBeLessThan(result.latestValue)
    expect(h30.lower95).toBeLessThan(h30.predicted)
    expect(h30.upper95).toBeGreaterThan(h30.predicted)

    // Verify GM(1,1) diagnostics (step ratio check + C/P + 4-tier grade)
    const gm11 = result.models.find((m) => m.modelId === 'gm11')!
    expect(gm11.greyDiagnostics).toBeDefined()
    expect(gm11.greyDiagnostics!.stepRatioPassed).toBe(true)
    expect(['好', '合格', '勉强', '不合格']).toContain(gm11.greyDiagnostics!.accuracyGradeZh)

    // Verify Asaoka asymptotic limit is negative near -22 mm
    const asaoka = result.models.find((m) => m.modelId === 'asaoka')!
    expect(asaoka.asymptoticLimitMm).not.toBeNull()
    expect(asaoka.asymptoticLimitMm!).toBeCloseTo(-22, 0)

    // Verify alarm threshold countdown: latest at day 75 is -18.62 mm => yellow(15) & orange(18) already exceeded, red(20) in ~20d
    const yellowCd = result.thresholdCountdown.find((c) => c.level === 'yellow')!
    const orangeCd = result.thresholdCountdown.find((c) => c.level === 'orange')!
    const redCd = result.thresholdCountdown.find((c) => c.level === 'red')!
    expect(yellowCd.alreadyExceeded).toBe(true)
    expect(orangeCd.alreadyExceeded).toBe(true)
    expect(redCd.alreadyExceeded).toBe(false)
    expect(redCd.daysUntilHit).not.toBeNull()
    expect(redCd.daysUntilHit!).toBeGreaterThan(5)
    expect(redCd.daysUntilHit!).toBeLessThan(60)
  })

  it('accurately forecasts positive heave (隆起) without any zero-clipping across all 7 models', () => {
    // True positive heave (pit unloading / grouting uplift): S(t) = +18 * t / (25 + t)
    const days = Array.from({ length: 14 }, (_, i) => i * 4)
    const samples = days.map((day) => ({
      day,
      value: (18 * day) / (25 + day)
    }))

    const result = runMultiModelForecast({
      pointId: 'LQ-08',
      samples,
      horizonsDays: [7, 15, 30],
      thresholds: { yellow: 12, orange: 14, red: 16 }
    })

    expect(result.direction).toBe('heave')
    expect(result.selectedModel.rSquared).toBeGreaterThan(0.99)
    const h30 = result.horizonSummary.find((h) => h.horizonDays === 30)!
    expect(h30.predicted).toBeGreaterThan(result.latestValue)
    expect(h30.predicted).toBeLessThan(18.5)

    // Hyperbolic model should recover asymptotic heave near +18mm
    const hyp = result.models.find((m) => m.modelId === 'hyperbolic')!
    expect(hyp.asymptoticLimitMm).toBeCloseTo(18.0, 0)
  })

  it('handles Logistic/Gompertz S-curve deformation accurately', () => {
    // Classic S-curve settlement: -16 / (1 + exp(-0.12*(t - 30)))
    const days = Array.from({ length: 16 }, (_, i) => i * 5)
    const samples = days.map((day) => ({
      day,
      value: -16 / (1 + Math.exp(-0.12 * (day - 30)))
    }))
    const res = runMultiModelForecast({ pointId: 'SC-03', samples })
    const lg = res.models.find((m) => m.modelId === 'logistic-gompertz')!
    expect(lg.rSquared).toBeGreaterThan(0.99)
    expect(lg.asymptoticLimitMm).toBeCloseTo(-16, 0)
  })
})
