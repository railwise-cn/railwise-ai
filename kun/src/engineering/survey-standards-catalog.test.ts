import { describe, expect, it } from 'vitest'
import {
  SURVEY_STANDARDS_CATALOG_VERSION,
  extractSectionFromCitation,
  extractStandardCodesFromText,
  listSurveyStandards,
  normalizeStandardCode,
  querySurveyStandards,
  verifyStandardCitation
} from './survey-standards-catalog.js'

describe('survey-standards-catalog', () => {
  it('lists all required rail-transit, railway, metro, leveling, foundation-pit and QC standards', () => {
    const listed = listSurveyStandards()
    expect(listed.catalogVersion).toBe(SURVEY_STANDARDS_CATALOG_VERSION)
    const codes = listed.standards.map((s) => s.code)
    expect(codes).toEqual(
      expect.arrayContaining([
        'TB 10601-2022',
        'TB 10101-2018',
        'GB/T 50308-2017',
        'GB 50911-2013',
        'CJJ/T 202-2013',
        'GB 50026-2020',
        'GB 50497-2019',
        'GB/T 12897-2006',
        'GB/T 12898-2009',
        'JGJ 8-2016',
        'GB/T 24356-2023'
      ])
    )
    expect(listed.totalClauses).toBeGreaterThanOrEqual(30)
    expect(listed.supersededStandards.some((s) => s.code === 'GB 50026-2007' && s.supersededBy === 'GB 50026-2020')).toBe(true)
  })

  it('normalizes and extracts standard codes and section locators reliably', () => {
    expect(normalizeStandardCode('gb/t50308—2017')).toBe('GB/T 50308-2017')
    expect(normalizeStandardCode('  tb10601-2022  ')).toBe('TB 10601-2022')
    expect(normalizeStandardCode('GB50026-2007')).toBe('GB 50026-2007')
    expect(extractStandardCodesFromText('依据 GB 50026-2007、TB 10601-2022 与 GB/T 50308-2017 编制')).toEqual([
      'GB 50026-2007',
      'TB 10601-2022',
      'GB/T 50308-2017'
    ])
    expect(extractSectionFromCitation('《城市轨道交通工程监测技术规范》（GB 50911-2013）第7.2.1条')).toBe('7.2.1')
    expect(extractSectionFromCitation('GB 50497-2019 8.0.4')).toBe('8.0.4')
  })

  it('retrieves verified TB 10601-2022 CPIII and GB/T 50308-2017 metro tolerances', () => {
    const cpiii = querySurveyStandards({ code: 'TB 10601-2022', query: 'CPIII 相对点位中误差 第三边余弦' })
    expect(cpiii.matches.length).toBeGreaterThan(0)
    expect(cpiii.matches[0]?.section).toBe('3.6.7')
    expect(cpiii.matches[0]?.tolerances).toMatchObject({
      adjacentRelativePointSigmaMaxMm: 1.0,
      thirdSideCosineCheckMaxMm: 2.0
    })

    const metroBreakthrough = querySurveyStandards({ code: 'GB/T 50308-2017', query: '区间贯通 横向 50mm 竖向 25mm' })
    expect(metroBreakthrough.matches[0]?.section).toBe('9.1.2')
    expect(metroBreakthrough.matches[0]?.tolerances).toMatchObject({
      lateralBreakthroughLimitMm: 50,
      verticalBreakthroughLimitMm: 25
    })

    const protection = querySurveyStandards({ code: 'CJJ/T 202-2013', query: '控制保护区 50m 特别保护区' })
    expect(protection.matches.some((m) => m.section === '3.1.2' && m.tolerances?.undergroundControlZoneM === 50)).toBe(true)
    expect(protection.matches.some((m) => m.section === '3.1.3' && m.tolerances?.specialProtectionZoneMinM === 5)).toBe(true)
  })

  it('detects superseded GB 50026-2007 and returns explicit replacement GB 50026-2020', () => {
    const verified = verifyStandardCitation({ code: 'GB 50026-2007' })
    expect(verified.status).toBe('superseded')
    expect(verified.verified).toBe(false)
    expect(verified.supersededBy).toBe('GB 50026-2020')
    expect(verified.replacementSuggestion).toContain('GB 50026-2020')

    const queried = querySurveyStandards({ code: 'GB 50026-2007', query: '导线 相对闭合差' })
    expect(queried.supersededWarning).toMatchObject({
      queriedCode: 'GB 50026-2007',
      supersededBy: 'GB 50026-2020'
    })
    expect(queried.matches.length).toBeGreaterThan(0)
    expect(queried.matches.every((m) => m.code === 'GB 50026-2020')).toBe(true)
  })

  it('verifies active citations and cleanly returns not_found without fabricating unlisted clauses', () => {
    const ok = verifyStandardCitation({ code: 'GB 50911-2013', section: '4.2.1' })
    expect(ok.status).toBe('active')
    expect(ok.verified).toBe(true)
    expect(ok.canonicalCitation).toBe('《城市轨道交通工程监测技术规范》（GB 50911-2013）第4.2.1条')
    expect(ok.clause?.summary).toContain('2√2 m0')

    const missingClause = verifyStandardCitation({ code: 'GB 50911-2013', section: '99.9.9' })
    expect(missingClause.status).toBe('not_found')
    expect(missingClause.verified).toBe(false)
    expect(missingClause.standardFound).toBe(true)
    expect(missingClause.clause).toBeUndefined()
    expect(missingClause.availableSections?.length).toBeGreaterThan(0)

    const missingStandard = verifyStandardCitation({ code: 'GB 99999-2099', section: '1.0.1' })
    expect(missingStandard.status).toBe('not_found')
    expect(missingStandard.verified).toBe(false)
    expect(missingStandard.standardFound).toBe(false)
  })

  it('filters mandatory clauses and leveling norms accurately', () => {
    const mandatory = querySurveyStandards({ code: 'GB 50497-2019', mandatoryOnly: true })
    expect(mandatory.matches.length).toBeGreaterThan(0)
    expect(mandatory.matches.every((m) => m.mandatory)).toBe(true)

    const leveling12 = querySurveyStandards({ code: 'GB/T 12897-2006', query: 'i角 15 闭合差 ±2√L ±4√L' })
    expect(leveling12.matches.some((m) => m.tolerances?.iAngleMaxArcsec === 15)).toBe(true)
    expect(leveling12.matches.some((m) => m.tolerances?.firstOrderClosureMmSqrtKm === '±2√L')).toBe(true)

    const leveling34 = querySurveyStandards({ code: 'GB/T 12898-2009', query: '闭合差 ±12√L ±20√L' })
    expect(leveling34.matches.some((m) => m.tolerances?.thirdOrderClosureMmSqrtKm === '±12√L')).toBe(true)
  })

  it('includes the 10 expanded geotechnical, foundation-pit, slope, and regional standards (23 active + 12 superseded)', () => {
    const listed = listSurveyStandards()
    expect(listed.totalStandards).toBeGreaterThanOrEqual(23)
    expect(listed.supersededStandards.length).toBeGreaterThanOrEqual(12)
    const codes = listed.standards.map((s) => s.code)
    expect(codes).toEqual(
      expect.arrayContaining([
        'GB 50021-2001(2009)',
        'GB 55003-2021',
        'JGJ 120-2012',
        'GB 50330-2013',
        'JGJ 94-2008',
        'JGJ 311-2013',
        'DB33/T 1096-2014',
        'DB33/T 1139-2017',
        'DG/TJ 08-2001-2016',
        'DB11/T 489-2016'
      ])
    )
    expect(normalizeStandardCode('GB 50021-2001（2009年版）')).toBe('GB 50021-2001(2009)')
    expect(normalizeStandardCode('dg/tj08-2001-2016')).toBe('DG/TJ 08-2001-2016')
    expect(normalizeStandardCode('jgj120-99')).toBe('JGJ 120-99')
    expect(verifyStandardCitation({ code: 'JGJ 120-99' })).toMatchObject({
      status: 'superseded',
      supersededBy: 'JGJ 120-2012'
    })
    expect(verifyStandardCitation({ code: 'GB 50330-2013', section: '5.2.3' })).toMatchObject({
      status: 'active',
      verified: true
    })

    // All 10 expanded geotechnical & regional standards must have >= 3 quantitative clauses with tolerances
    const expanded10 = [
      'GB 50021-2001(2009)',
      'GB 55003-2021',
      'JGJ 120-2012',
      'GB 50330-2013',
      'JGJ 94-2008',
      'JGJ 311-2013',
      'DB33/T 1096-2014',
      'DB33/T 1139-2017',
      'DG/TJ 08-2001-2016',
      'DB11/T 489-2016'
    ]
    expect(listed.totalClauses).toBeGreaterThanOrEqual(75)
    for (const code of expanded10) {
      const entry = listed.standards.find((s) => s.code === code)
      expect(entry, `missing standard ${code}`).toBeDefined()
      expect(entry!.clauseCount, `${code} should have >= 3 clauses`).toBeGreaterThanOrEqual(3)
      const q = querySurveyStandards({ code })
      expect(q.matches.some((m) => m.tolerances && Object.keys(m.tolerances).length > 0), `${code} should carry structured tolerances`).toBe(true)
    }
  })
})
