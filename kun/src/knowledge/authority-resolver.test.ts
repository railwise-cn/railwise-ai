import { describe, expect, it } from 'vitest'
import {
  AUTHORITY_TIER_RANK,
  evaluateRegionMatch,
  inferStandardAuthority,
  resolveStandardAuthority
} from './authority-resolver.js'

describe('authority-resolver (five-tier engineering precedence)', () => {
  it('ranks the five authority tiers strictly from district down to internal', () => {
    expect(AUTHORITY_TIER_RANK.district).toBeLessThan(AUTHORITY_TIER_RANK.municipal)
    expect(AUTHORITY_TIER_RANK.municipal).toBeLessThan(AUTHORITY_TIER_RANK.provincial)
    expect(AUTHORITY_TIER_RANK.provincial).toBeLessThan(AUTHORITY_TIER_RANK.national)
    expect(AUTHORITY_TIER_RANK.national).toBeLessThan(AUTHORITY_TIER_RANK.internal)
  })

  it('infers authority tier, code, and region from titles and codes', () => {
    expect(inferStandardAuthority('DG/TJ 08-61-2018 基坑工程技术标准')).toEqual({
      authorityTier: 'municipal',
      standardCode: 'DG/TJ 08-61-2018',
      regionTag: '上海'
    })
    expect(inferStandardAuthority('DB33/T 1139-2017 浙江省城市轨道交通结构安全保护监测技术规程')).toEqual({
      authorityTier: 'provincial',
      standardCode: 'DB33/T 1139-2017',
      regionTag: '浙江'
    })
    expect(inferStandardAuthority('GB 50497-2019 建筑基坑工程监测技术标准')).toEqual({
      authorityTier: 'national',
      standardCode: 'GB 50497-2019',
      regionTag: '全国'
    })
    expect(inferStandardAuthority('浦东新区轨道交通保护区监测实施细则（2026）')).toMatchObject({
      authorityTier: 'district',
      regionTag: '浦东新区'
    })
    expect(inferStandardAuthority('某轨道交通地勘详勘报告（初稿）')).toEqual({
      authorityTier: 'internal'
    })
  })

  it('prefers matching regional standard over national, but demotes mismatched-region local standards', () => {
    const resolved = resolveStandardAuthority(
      [
        {
          id: 'gb',
          title: '建筑基坑工程监测技术标准',
          standardCode: 'GB 50497-2019',
          authorityTier: 'national',
          regionTag: '全国',
          status: 'active',
          sourceLayer: 'public_kb',
          numericLimit: 20,
          unit: 'mm'
        },
        {
          id: 'zj',
          title: '浙江省城市轨道交通结构安全保护监测技术规程',
          standardCode: 'DB33/T 1139-2017',
          authorityTier: 'provincial',
          regionTag: '浙江',
          status: 'active',
          sourceLayer: 'local_personal',
          numericLimit: 10,
          unit: 'mm'
        },
        {
          id: 'bj',
          title: '北京市建筑基坑支护技术规程',
          standardCode: 'DB11/T 489-2016',
          authorityTier: 'municipal',
          regionTag: '北京',
          status: 'active',
          sourceLayer: 'local_personal',
          numericLimit: 8,
          unit: 'mm'
        }
      ],
      { projectRegion: '杭州市' }
    )

    expect(evaluateRegionMatch({ authorityTier: 'provincial', regionTag: '浙江' }, '杭州市')).toBe('matched')
    expect(evaluateRegionMatch({ authorityTier: 'municipal', regionTag: '北京' }, '杭州市')).toBe('mismatched')
    expect(resolved.winning?.id).toBe('zj')
    expect(resolved.hasConflict).toBe(true)
    const bjItem = resolved.ranked.find((item) => item.id === 'bj')
    expect(bjItem?.regionMatch).toBe('mismatched')
    expect(bjItem?.selected).toBe(false)
    expect(resolved.explanation).toContain('DB33/T 1139-2017')
    expect(resolved.explanation).toContain('杭州市')
  })

  it('never lets a superseded standard beat an active standard and applies stricter-limit tiebreaking', () => {
    const resolved = resolveStandardAuthority([
      {
        id: 'old',
        title: '旧版区县细则',
        authorityTier: 'district',
        regionTag: '滨江区',
        status: 'superseded',
        sourceLayer: 'local_project',
        numericLimit: 5,
        unit: 'mm'
      },
      {
        id: 'nat-loose',
        title: '国标常规限值',
        standardCode: 'GB 50497-2019',
        authorityTier: 'national',
        regionTag: '全国',
        status: 'active',
        sourceLayer: 'public_kb',
        numericLimit: 20,
        unit: 'mm'
      },
      {
        id: 'nat-strict',
        title: '国标轨交保护区限值',
        standardCode: 'CJJ/T 202-2013',
        authorityTier: 'national',
        regionTag: '全国',
        status: 'active',
        sourceLayer: 'local_personal',
        numericLimit: 10,
        unit: 'mm'
      }
    ])

    expect(resolved.winning?.id).toBe('nat-strict')
    expect(resolved.ranked.at(-1)?.id).toBe('old')
    expect(resolved.ranked.at(-1)?.reason).toContain('已废止')
  })
})
