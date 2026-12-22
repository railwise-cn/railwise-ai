import { describe, expect, it } from 'vitest'
import {
  applyHampelFilter,
  applySavitzkyGolayFilter,
  detectAndSpliceStepJumps,
  runKalmanRtsSmoother,
  runMonitoringSignalPipeline,
  separateThermalSeasonalDeformation,
  type MonitoringSignalSample
} from './monitoring-signal-engine.js'

describe('monitoring-signal-engine (Hampel, Step Splice, Kalman+RTS, Savitzky-Golay, Thermal Separation)', () => {
  it('strips automated total-station spike outliers with Hampel k·MAD without smearing real step transitions', () => {
    // 25 samples: smooth settlement -0.2*t, with 2 isolated spikes at indices 6 and 18
    const samples: MonitoringSignalSample[] = Array.from({ length: 25 }, (_, i) => {
      let val = -0.2 * i
      if (i === 6) val -= 8.5 // train occlusion spike
      if (i === 18) val += 7.2 // refraction spike
      return { day: i, value: val }
    })

    const res = applyHampelFilter(samples, { halfWindow: 3, k: 3.0 })
    expect(res.outlierIndices).toEqual([6, 18])
    expect(res.outlierCount).toBe(2)
    expect(Math.abs(res.cleaned[6]! - -1.2)).toBeLessThan(0.5)
    expect(Math.abs(res.cleaned[18]! - -3.6)).toBeLessThan(0.5)

    // Real persistent step at index 12 (+5.0mm datum shift) must NOT be erased as isolated spikes
    const stepSamples: MonitoringSignalSample[] = Array.from({ length: 24 }, (_, i) => ({
      day: i,
      value: i < 12 ? -1.0 : 4.0
    }))
    const stepRes = applyHampelFilter(stepSamples, { halfWindow: 3, k: 3.0, preserveSteps: true })
    expect(stepRes.outlierCount).toBe(0)
    expect(stepRes.cleaned[12]).toBe(4.0)
  })

  it('detects datum jump / prism re-burial offset and splices a continuous deformation curve', () => {
    // Underlying linear settlement -0.15 mm/day; at index 14 (day 14) prism shift adds +6.4 mm
    const samples: MonitoringSignalSample[] = Array.from({ length: 28 }, (_, i) => ({
      day: i,
      value: -0.15 * i + (i >= 14 ? 6.4 : 0) + 0.04 * Math.sin(i * 1.7)
    }))

    const spliced = detectAndSpliceStepJumps(samples, { halfWindow: 4, thresholdSigma: 4.0 })
    expect(spliced.jumps).toHaveLength(1)
    expect(spliced.jumps[0]!.index).toBe(14)
    expect(spliced.jumps[0]!.offset).toBeCloseTo(6.4, 1)
    // Verify post-jump spliced value matches underlying true signal (samples[27] - 6.4) within 0.05 mm
    expect(spliced.spliced[27]).toBeCloseTo(samples[27]!.value - 6.4, 1)
  })

  it('runs constant-velocity Kalman + RTS backward smoother on non-uniform Δt and tracks velocity & uncertainty', () => {
    // Non-uniform days with true constant velocity -0.4 mm/day + zero-mean deterministic jitter
    const days = [0, 0.5, 1, 2.5, 3, 5, 6, 8.5, 10, 12, 15, 16, 19, 21, 24, 28, 30]
    const samples: MonitoringSignalSample[] = days.map((d, i) => ({
      day: d,
      value: -0.4 * d + 0.6 * Math.sin(i * 2.3)
    }))

    const kf = runKalmanRtsSmoother(samples, { measurementNoiseSigma: 0.5, processNoiseQ: 0.002 })
    expect(kf.smoothed).toHaveLength(samples.length)
    expect(kf.velocity).toHaveLength(samples.length)
    expect(kf.sigma.every((s) => s > 0 && s < 0.6)).toBe(true)

    // Mid-series RTS smoothed error should be smaller than raw noise RMSE
    const rawRmse = Math.sqrt(
      samples.reduce((s, pt) => s + (pt.value - -0.4 * pt.day) ** 2, 0) / samples.length
    )
    const smoothRmse = Math.sqrt(
      samples.reduce((s, pt, idx) => s + (kf.smoothed[idx]! - -0.4 * pt.day) ** 2, 0) / samples.length
    )
    expect(smoothRmse).toBeLessThan(rawRmse * 0.6)
    // Velocity estimate in interior should closely match -0.4 mm/day
    expect(kf.velocity[8]).toBeCloseTo(-0.4, 1)
  })

  it('preserves quadratic curvature with Savitzky-Golay filter on irregular sampling', () => {
    const days = [0, 1, 2.2, 3.1, 4, 5.5, 6.2, 7, 8.3, 9.1, 10, 11.4, 12]
    // Exact quadratic y(t) = -0.1 * t^2 + 0.5 * t
    const samples: MonitoringSignalSample[] = days.map((d) => ({
      day: d,
      value: -0.1 * d * d + 0.5 * d
    }))
    const sg = applySavitzkyGolayFilter(samples, { windowSize: 7, polyOrder: 2 })
    for (let i = 0; i < samples.length; i += 1) {
      expect(sg.smoothed[i]).toBeCloseTo(samples[i]!.value, 3)
      // Derivative dy/dt = -0.2*t + 0.5
      expect(sg.derivative[i]).toBeCloseTo(-0.2 * days[i]! + 0.5, 2)
    }
  })

  it('cleanly separates apparent thermal & seasonal movement from net structural deformation', () => {
    // True mechanical settlement: s_mech(t) = -0.025 * t (linear drift -9 mm over 360 days)
    // True thermal response: alpha = 0.18 mm/°C, temperature T(t) = 15 + 12*sin(2πt/365.25) + 4*cos(t/4)
    const samples: MonitoringSignalSample[] = Array.from({ length: 72 }, (_, idx) => {
      const day = idx * 5
      const tempC = 15 + 12 * Math.sin((2 * Math.PI * day) / 365.25) + 4 * Math.cos(day * 0.27)
      const temp0 = 15 + 4
      const mech = -0.025 * day
      const thermal = 0.18 * (tempC - temp0)
      return {
        day,
        value: mech + thermal,
        temperatureC: tempC
      }
    })

    const sep = separateThermalSeasonalDeformation(samples, { includeHarmonics: true, ridgeLambda: 1e-4 })
    expect(sep.fitted).toBe(true)
    expect(sep.rSquared).toBeGreaterThan(0.99)
    expect(sep.coefficients.alphaTempMmPerC).toBeCloseTo(0.18, 1)
    expect(sep.thermalVarianceSharePct).toBeGreaterThan(10)

    // Verify recovered net mechanical deformation matches true -0.025*t within < 0.25 mm!
    for (let i = 0; i < samples.length; i += 1) {
      const trueMech = -0.025 * samples[i]!.day
      expect(Math.abs(sep.netMechanicalDeformation[i]! - trueMech)).toBeLessThan(0.25)
    }
  })

  it('executes full end-to-end signal pipeline combining Hampel + Step Splice + Kalman + Thermal separation', () => {
    const samples: MonitoringSignalSample[] = Array.from({ length: 40 }, (_, i) => {
      const day = i * 3
      const tempC = 18 + 8 * Math.sin((2 * Math.PI * day) / 365.25) + 3 * Math.sin(i * 0.9)
      let val = -0.06 * day + 0.15 * (tempC - 18) + (i >= 20 ? 4.5 : 0)
      if (i === 9) val -= 9.0 // spike
      return { day, value: val, temperatureC: tempC }
    })

    const out = runMonitoringSignalPipeline({ pointId: 'DB-09', samples })
    expect(out.pointId).toBe('DB-09')
    expect(out.hampel.outlierIndices).toContain(9)
    expect(out.stepSplice.jumps.length).toBeGreaterThanOrEqual(1)
    expect(out.thermalSeparation.fitted).toBe(true)
    expect(out.netSmoothedDeformation).toHaveLength(40)
    // End net deformation should closely track true -0.06 * 117 = -7.02 mm
    expect(out.netSmoothedDeformation[39]).toBeCloseTo(-7.02, 0)
  })
})
