import { describe, expect, it } from 'vitest'
import { resolveClientEngineeringScenario } from './engineering-scenario-catalog'

describe('resolveClientEngineeringScenario', () => {
  it('resolves a pure leveling control package (0 plane obs, >0 height obs) to general-leveling-trig instead of general-plane-control', () => {
    const scenario = resolveClientEngineeringScenario({
      name: 'leica-gsi-cumulative-leveling',
      taskType: 'control-network',
      hasControlPackage: true,
      hasPlaneObservations: false,
      hasHeightObservations: true,
      planeGradePreset: 'cpiii-1sec',
      heightGradePreset: 'leveling-grade-2'
    })
    expect(scenario.id).toBe('general-leveling-trig')
    expect(scenario.shortBadgeZh).toContain('高程')
  })

  it('resolves controlDomain="height" to general-leveling-trig when no explicit HSR/Metro/Highway matches', () => {
    const scenario = resolveClientEngineeringScenario({
      name: '新建内业任务',
      hasControlPackage: true,
      controlDomain: 'height',
      planeGradePreset: 'order-1-traverse',
      heightGradePreset: 'leveling-grade-3'
    })
    expect(scenario.id).toBe('general-leveling-trig')
  })

  it('still resolves HSR, Metro, and Highway leveling packages when explicitly matched by height preset or project name', () => {
    expect(
      resolveClientEngineeringScenario({
        name: '京沪高铁二等水准联测',
        hasControlPackage: true,
        hasPlaneObservations: false,
        hasHeightObservations: true,
        heightGradePreset: 'hsr-cpiii-precision-leveling'
      }).id
    ).toBe('hsr-railway-cp')

    expect(
      resolveClientEngineeringScenario({
        name: '地铁二号线区间水准控制',
        hasControlPackage: true,
        hasPlaneObservations: false,
        hasHeightObservations: true,
        heightGradePreset: 'metro-precision-leveling'
      }).id
    ).toBe('metro-urban-rail-control')

    expect(
      resolveClientEngineeringScenario({
        name: '高速公路特大桥跨河水准',
        hasControlPackage: true,
        hasPlaneObservations: false,
        hasHeightObservations: true
      }).id
    ).toBe('highway-bridge-tunnel-control')
  })

  it('preserves explicit user-chosen scenarioId even for pure leveling packages', () => {
    for (const scenarioId of ['metro-protection-operational', 'metro-urban-rail-control', 'hsr-railway-cp'] as const) {
      const scenario = resolveClientEngineeringScenario({
        name: 'leica-gsi-cumulative-leveling',
        taskContext: { scenarioId },
        hasControlPackage: true,
        hasPlaneObservations: false,
        hasHeightObservations: true,
        controlDomain: 'height'
      })
      expect(scenario.id).toBe(scenarioId)
    }
  })

  it('keeps plane and dual control packages resolving to plane control when no special preset matches', () => {
    expect(
      resolveClientEngineeringScenario({
        name: '厂区导线测量',
        hasControlPackage: true,
        hasPlaneObservations: true,
        hasHeightObservations: true,
        controlDomain: 'dual',
        planeGradePreset: 'order-1-traverse'
      }).id
    ).toBe('general-plane-control')
  })
})
