import { describe, expect, it } from 'vitest'
import { ReportFieldProvenanceV1 } from '../contracts/engineering-report-host.js'
import {
  buildDemoTunnelDefects,
  inspectTunnelSurfaceDefects
} from './tunnel-vision-defect-engine.js'

describe('Wave B3: RuiJian tunnel surface defect inspection engine', () => {
  it('grades cracks, dislocations, leakage, spalling & joint openings deterministically and renders collision-free unwrapped SVG', () => {
    const result = inspectTunnelSurfaceDefects({
      sectionName: '宁波轨交1号线 K12+340~K12+380 下穿影响段',
      defects: buildDemoTunnelDefects('soft-clay-crossing')
    })

    expect(result.totalDefects).toBe(5)
    expect(result.overallSeverity).toBe('grade_4')
    expect(result.countsBySeverity.grade_4).toBe(1)
    expect(result.countsBySeverity.grade_3).toBe(2)
    expect(result.maxCrackWidthMm).toBeCloseTo(0.56, 2)
    expect(result.maxDislocationMm).toBeCloseTo(12.4, 1)
    expect(result.totalLeakageAreaM2).toBeCloseTo(0.95, 2)
    expect(result.reportFields.map((f) => f.fieldKey)).toEqual([
      'ruijian_defect_total',
      'ruijian_max_crack_width_mm',
      'ruijian_max_dislocation_mm',
      'ruijian_leakage_area_m2'
    ])
    for (const field of result.reportFields) {
      expect(() => ReportFieldProvenanceV1.parse(field)).not.toThrow()
    }
    expect(result.unwrappedSvg).toContain('<svg')
    expect(result.unwrappedSvg).toContain('R#210')
    expect(result.unwrappedSvg).toContain('DF-01')
    expect(result.disclaimer).toContain('AI 辅助筛查')
  })
})
