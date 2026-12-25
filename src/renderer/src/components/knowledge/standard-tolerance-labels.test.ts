import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  formatToleranceLabel,
  formatToleranceValue,
  STANDARD_TOLERANCE_SPECS
} from './standard-tolerance-labels'

describe('standard-tolerance-labels (100% coverage across all 24 offline standards)', () => {
  it('maps every single tolerance key in kun/src/engineering/survey-standards-catalog.ts in both zh and en', () => {
    const catalogPath = resolve(process.cwd(), 'kun/src/engineering/survey-standards-catalog.ts')
    const source = readFileSync(catalogPath, 'utf8')
    const keys = new Set<string>()
    for (const block of source.matchAll(/tolerances:\s*\{([\s\S]*?)\}/g)) {
      for (const kv of block[1]!.matchAll(/([A-Za-z0-9_]+)\s*:\s*[^,\n}]+/g)) {
        keys.add(kv[1]!)
      }
    }

    expect(keys.size).toBeGreaterThanOrEqual(150)

    const missingZh: string[] = []
    const missingEn: string[] = []
    for (const key of [...keys].sort()) {
      const spec = STANDARD_TOLERANCE_SPECS[key]
      if (!spec?.zh?.trim()) missingZh.push(key)
      if (!spec?.en?.trim()) missingEn.push(key)
    }

    expect(missingZh).toEqual([])
    expect(missingEn).toEqual([])
  })

  it('formats TB 10601-2022 labels and units cleanly without leaking raw camelCase or duplicate units', () => {
    expect(formatToleranceLabel('routeLevelingClosureMmSqrtKm', true)).toBe('线路水准闭合差')
    expect(formatToleranceLabel('cpiiiRemeasureCoordDiffMaxMm', true)).toBe('CPIII 平面复测坐标较差')
    expect(formatToleranceLabel('chord10mProfileAlignmentMaxMm', true)).toBe('10m 弦高低/轨向偏差')

    expect(formatToleranceValue('adjacentHeightSigmaMaxMm', 0.5, true)).toBe('0.5 mm')
    expect(formatToleranceValue('cpiiiLevelingClosureMmSqrtKm', '±6√K', true)).toBe('±6√K mm')
    expect(formatToleranceValue('iAngleMaxArcsec', 15, true)).toBe('15″')
    expect(formatToleranceValue('wallDeflectionMaxMm', '≤ 30 mm', true)).toBe('≤ 30 mm')
    expect(formatToleranceValue('grade1InclinometerPctH', 0.3, true)).toBe('0.3%H')
    expect(formatToleranceValue('excellentMinScore', 90, true)).toBe('90 分')
    expect(formatToleranceValue('excellentMinScore', 90, false)).toBe('90 pts')
  })
})
