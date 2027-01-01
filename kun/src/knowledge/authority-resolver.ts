import type {
  AuthorityCandidateV1,
  AuthorityConflictResolutionV1,
  AuthorityResolvedItemV1,
  StandardAuthorityTierV1
} from '../contracts/knowledge-library.js'

/**
 * Five-tier engineering standard authority precedence (lower rank = higher priority):
 *   1. district   — 区县细则（最细属地约束）
 *   2. municipal  — 市级规程（如沪/京/津/渝/杭/甬/深/穗等）
 *   3. provincial — 省级地标（如 DB33/DB32/DB44 等）
 *   4. national   — 国标/行标（GB/JGJ/TB/CJJ/JTG 等）
 *   5. internal   — 单位内部技术措施 / 项目级资料
 */
export const AUTHORITY_TIER_RANK: Readonly<Record<StandardAuthorityTierV1, number>> = {
  district: 1,
  municipal: 2,
  provincial: 3,
  national: 4,
  internal: 5
}

export const AUTHORITY_TIER_LABELS_ZH: Readonly<Record<StandardAuthorityTierV1, string>> = {
  district: '区县细则',
  municipal: '市级规程',
  provincial: '省级地标',
  national: '国标/行标',
  internal: '单位内部'
}

const MUNICIPAL_CODE_PREFIXES: ReadonlyArray<{ pattern: RegExp; region: string }> = [
  { pattern: /\bDG\/TJ\s*08[-\s]\d+(?:-\d{4})?\b/i, region: '上海' },
  { pattern: /\bDB31(?:\/T)?\s*\d+(?:-\d{4})?\b/i, region: '上海' },
  { pattern: /\bDB11(?:\/T)?\s*\d+(?:-\d{4})?\b/i, region: '北京' },
  { pattern: /\bDB12(?:\/T)?\s*\d+(?:-\d{4})?\b/i, region: '天津' },
  { pattern: /\bDB50(?:\/T)?\s*\d+(?:-\d{4})?\b/i, region: '重庆' },
  { pattern: /\bSJG\s*\d+(?:-\d{4})?\b/i, region: '深圳' },
  { pattern: /\bDB4403(?:\/T)?\s*\d+(?:-\d{4})?\b/i, region: '深圳' },
  { pattern: /\bDB3301(?:\/T)?\s*\d+(?:-\d{4})?\b/i, region: '杭州' },
  { pattern: /\bDB3302(?:\/T)?\s*\d+(?:-\d{4})?\b/i, region: '宁波' },
  { pattern: /\bDB3201(?:\/T)?\s*\d+(?:-\d{4})?\b/i, region: '南京' },
  { pattern: /\bDB4401(?:\/T)?\s*\d+(?:-\d{4})?\b/i, region: '广州' }
]

const PROVINCIAL_CODE_PREFIXES: ReadonlyArray<{ pattern: RegExp; region: string }> = [
  { pattern: /\bDB33(?:\/T)?\s*\d+(?:-\d{4})?\b/i, region: '浙江' },
  { pattern: /\bDB32(?:\/T)?\s*\d+(?:-\d{4})?\b/i, region: '江苏' },
  { pattern: /\bDBJ\/T\s*15[-\s]\d+(?:-\d{4})?\b/i, region: '广东' },
  { pattern: /\bDB44(?:\/T)?\s*\d+(?:-\d{4})?\b/i, region: '广东' },
  { pattern: /\bDB42(?:\/T)?\s*\d+(?:-\d{4})?\b/i, region: '湖北' },
  { pattern: /\bDB51(?:\/T)?\s*\d+(?:-\d{4})?\b/i, region: '四川' },
  { pattern: /\bDB37(?:\/T)?\s*\d+(?:-\d{4})?\b/i, region: '山东' },
  { pattern: /\bDB35(?:\/T)?\s*\d+(?:-\d{4})?\b/i, region: '福建' },
  { pattern: /\bDB34(?:\/T)?\s*\d+(?:-\d{4})?\b/i, region: '安徽' },
  { pattern: /\bDB43(?:\/T)?\s*\d+(?:-\d{4})?\b/i, region: '湖南' },
  { pattern: /\bDB41(?:\/T)?\s*\d+(?:-\d{4})?\b/i, region: '河南' },
  { pattern: /\bDB61(?:\/T)?\s*\d+(?:-\d{4})?\b/i, region: '陕西' },
  { pattern: /\bDB21(?:\/T)?\s*\d+(?:-\d{4})?\b/i, region: '辽宁' },
  { pattern: /\bDB13(?:\/T)?\s*\d+(?:-\d{4})?\b/i, region: '河北' }
]

const NATIONAL_CODE_PATTERN =
  /\b((?:GB|JGJ|TB|CJJ|JTG|SL|DL|CH|DZ|YS|SY)(?:\/T)?\s*\d+(?:\.\d+)?(?:-\d{4}(?:\(\d{4}\))?)?)\b/i

const CITY_REGION_KEYWORDS: ReadonlyArray<{ keyword: string; region: string; province?: string }> = [
  { keyword: '上海', region: '上海' },
  { keyword: '北京', region: '北京' },
  { keyword: '天津', region: '天津' },
  { keyword: '重庆', region: '重庆' },
  { keyword: '杭州', region: '杭州', province: '浙江' },
  { keyword: '宁波', region: '宁波', province: '浙江' },
  { keyword: '温州', region: '温州', province: '浙江' },
  { keyword: '绍兴', region: '绍兴', province: '浙江' },
  { keyword: '苏州', region: '苏州', province: '江苏' },
  { keyword: '南京', region: '南京', province: '江苏' },
  { keyword: '无锡', region: '无锡', province: '江苏' },
  { keyword: '深圳', region: '深圳', province: '广东' },
  { keyword: '广州', region: '广州', province: '广东' },
  { keyword: '武汉', region: '武汉', province: '湖北' },
  { keyword: '成都', region: '成都', province: '四川' },
  { keyword: '西安', region: '西安', province: '陕西' },
  { keyword: '青岛', region: '青岛', province: '山东' },
  { keyword: '厦门', region: '厦门', province: '福建' },
  { keyword: '福州', region: '福州', province: '福建' },
  { keyword: '长沙', region: '长沙', province: '湖南' },
  { keyword: '合肥', region: '合肥', province: '安徽' },
  { keyword: '郑州', region: '郑州', province: '河南' }
]

const PROVINCE_KEYWORDS: readonly string[] = [
  '浙江', '江苏', '广东', '湖北', '四川', '山东', '福建', '安徽', '湖南', '河南', '陕西', '辽宁', '河北', '云南', '贵州', '江西', '广西'
]

export interface InferredAuthority {
  authorityTier: StandardAuthorityTierV1
  standardCode?: string
  regionTag?: string
}

function normalizeCodeSpacing(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').toUpperCase()
}

export function inferStandardAuthority(text: string): InferredAuthority {
  const sample = text.slice(0, 4000)

  // 1. District-level rules (区/县/新区/园区 细则/管理办法/规定)
  const districtMatch = sample.match(/([\u4e00-\u9fa5]{2,8}(?:区|县|新区|经开区|高新区|管委会)).{0,24}(?:实施细则|管理办法|技术规定|控制指标|保护区规定|监理细则|监测细则)/)
  if (districtMatch) {
    return {
      authorityTier: 'district',
      regionTag: districtMatch[1]
    }
  }

  // 2. Explicit municipal standard codes (DG/TJ 08, DB11, DB31, DB3301, DB3302, SJG, etc.)
  for (const entry of MUNICIPAL_CODE_PREFIXES) {
    const match = sample.match(entry.pattern)
    if (match) {
      return {
        authorityTier: 'municipal',
        standardCode: normalizeCodeSpacing(match[0]),
        regionTag: entry.region
      }
    }
  }

  // 3. Explicit provincial standard codes (DB33, DB32, DB44, etc.)
  for (const entry of PROVINCIAL_CODE_PREFIXES) {
    const match = sample.match(entry.pattern)
    if (match) {
      return {
        authorityTier: 'provincial',
        standardCode: normalizeCodeSpacing(match[0]),
        regionTag: entry.region
      }
    }
  }

  // 4. Explicit national / industry standard codes (GB, JGJ, TB, CJJ, etc.)
  const nationalMatch = sample.match(NATIONAL_CODE_PATTERN)
  if (nationalMatch) {
    return {
      authorityTier: 'national',
      standardCode: normalizeCodeSpacing(nationalMatch[1]),
      regionTag: '全国'
    }
  }

  // 5. Enterprise / internal standards (Q/..., 企业标准, 内部技术措施, 地勘报告, 监测方案)
  const enterpriseCode = sample.match(/\b(Q\/[A-Z0-9]{2,12}\s*\d+(?:-\d{4})?)\b/i)
  if (enterpriseCode) {
    return {
      authorityTier: 'internal',
      standardCode: normalizeCodeSpacing(enterpriseCode[1])
    }
  }

  // 6. Heuristic regional title match (e.g. 杭州市地铁保护区... / 浙江省基坑...)
  const looksLikeStandard = /(?:规范|规程|标准|导则|指南|规定|细则|技术要求)/.test(sample)
  if (looksLikeStandard) {
    for (const city of CITY_REGION_KEYWORDS) {
      if (sample.includes(city.keyword)) {
        return {
          authorityTier: 'municipal',
          regionTag: city.region
        }
      }
    }
    for (const prov of PROVINCE_KEYWORDS) {
      if (sample.includes(prov)) {
        return {
          authorityTier: 'provincial',
          regionTag: prov
        }
      }
    }
  }

  return {
    authorityTier: 'internal'
  }
}

function normalizeRegionToken(region?: string): string {
  if (!region) return ''
  return region.trim().replace(/(?:省|市|壮族自治区|自治区|特别行政区)$/u, '')
}

function provinceForCity(regionToken: string): string | undefined {
  return CITY_REGION_KEYWORDS.find((item) => item.region === regionToken)?.province
}

export function evaluateRegionMatch(
  candidate: Pick<AuthorityCandidateV1, 'authorityTier' | 'regionTag'>,
  projectRegion?: string
): 'matched' | 'national' | 'unspecified' | 'mismatched' {
  if (candidate.authorityTier === 'national') return 'national'
  if (candidate.authorityTier === 'internal') return 'unspecified'
  const candidateRegion = normalizeRegionToken(candidate.regionTag)
  if (!candidateRegion) return 'unspecified'
  const normalizedProject = normalizeRegionToken(projectRegion)
  if (!normalizedProject) return 'unspecified'

  if (
    candidateRegion === normalizedProject ||
    candidateRegion.includes(normalizedProject) ||
    normalizedProject.includes(candidateRegion)
  ) {
    return 'matched'
  }

  const projectProvince = provinceForCity(normalizedProject)
  if (projectProvince && candidateRegion === projectProvince) {
    return 'matched'
  }
  const candidateProvince = provinceForCity(candidateRegion)
  if (candidateProvince && candidateProvince === normalizedProject) {
    return 'matched'
  }

  return 'mismatched'
}

export interface ResolveAuthorityOptions {
  projectRegion?: string
  preferStricterLimit?: boolean
}

export function resolveStandardAuthority(
  candidates: readonly AuthorityCandidateV1[],
  options: ResolveAuthorityOptions = {}
): AuthorityConflictResolutionV1 {
  const projectRegion = options.projectRegion?.trim() || undefined
  const preferStricterLimit = options.preferStricterLimit !== false

  if (candidates.length === 0) {
    return {
      projectRegion,
      winning: null,
      ranked: [],
      hasConflict: false,
      explanation: '未提供可裁决的规范依据。'
    }
  }

  const enriched = candidates.map((candidate) => {
    const authorityRank = AUTHORITY_TIER_RANK[candidate.authorityTier]
    const regionMatch = evaluateRegionMatch(candidate, projectRegion)
    return {
      ...candidate,
      authorityRank,
      regionMatch,
      selected: false,
      reason: ''
    } satisfies AuthorityResolvedItemV1
  })

  const effectiveTierWeight = (item: AuthorityResolvedItemV1): number => {
    if (item.status === 'superseded') return 100 + item.authorityRank
    // A mismatched regional standard (e.g. Beijing DB11 for a Zhejiang project)
    // must NOT override national or matching regional standards.
    if (item.regionMatch === 'mismatched') return 50 + item.authorityRank
    return item.authorityRank
  }

  const sourceLayerWeight = (layer: AuthorityCandidateV1['sourceLayer']): number => {
    switch (layer) {
      case 'local_project': return 1
      case 'local_personal': return 2
      case 'org_pack': return 3
      case 'public_kb': return 4
    }
  }

  const sorted = [...enriched].sort((a, b) => {
    const weightDiff = effectiveTierWeight(a) - effectiveTierWeight(b)
    if (weightDiff !== 0) return weightDiff

    if (preferStricterLimit && typeof a.numericLimit === 'number' && typeof b.numericLimit === 'number') {
      const limitDiff = Math.abs(a.numericLimit) - Math.abs(b.numericLimit)
      if (limitDiff !== 0) return limitDiff
    }

    return sourceLayerWeight(a.sourceLayer) - sourceLayerWeight(b.sourceLayer)
  })

  const activeApplicable = sorted.filter((item) => item.status === 'active' && item.regionMatch !== 'mismatched')
  const winner = activeApplicable[0] ?? sorted[0] ?? null

  const ranked = sorted.map((item) => {
    const isWinner = winner !== null && item.id === winner.id
    const tierLabel = AUTHORITY_TIER_LABELS_ZH[item.authorityTier]
    let reason: string
    if (item.status === 'superseded') {
      reason = `已废止版本（${tierLabel}），不得作为现行控制依据`
    } else if (item.regionMatch === 'mismatched') {
      reason = `异地地方标准（${item.regionTag ?? tierLabel}），与当前项目属地「${projectRegion}」不匹配，仅作参考`
    } else if (isWinner) {
      reason = `首选依据（${tierLabel}${item.regionTag ? ` · ${item.regionTag}` : ''}，五层优先级第 ${item.authorityRank} 级）`
    } else if (winner && item.authorityRank > winner.authorityRank) {
      reason = `被更细属地层级「${AUTHORITY_TIER_LABELS_ZH[winner.authorityTier]}」覆盖，作底线对照`
    } else if (
      preferStricterLimit &&
      winner &&
      typeof winner.numericLimit === 'number' &&
      typeof item.numericLimit === 'number' &&
      Math.abs(item.numericLimit) > Math.abs(winner.numericLimit)
    ) {
      reason = `同级限值更宽（${item.numericLimit}${item.unit ?? ''} > ${winner.numericLimit}${winner.unit ?? ''}），按最严值原则取前者`
    } else {
      reason = `同级参考依据（${tierLabel}）`
    }
    return {
      ...item,
      selected: isWinner,
      reason
    }
  })

  const winning = ranked.find((item) => item.selected) ?? null
  const distinctActiveTiers = new Set(activeApplicable.map((item) => item.authorityTier))
  const distinctNumericLimits = new Set(
    activeApplicable
      .filter((item) => typeof item.numericLimit === 'number')
      .map((item) => `${Math.abs(item.numericLimit!)}:${item.unit ?? ''}`)
  )
  const hasSuperseded = ranked.some((item) => item.status === 'superseded')
  const hasMismatchedRegion = ranked.some((item) => item.regionMatch === 'mismatched')
  const hasConflict =
    distinctActiveTiers.size > 1 ||
    distinctNumericLimits.size > 1 ||
    hasSuperseded ||
    hasMismatchedRegion

  const explanationParts: string[] = []
  if (winning) {
    const codeText = winning.standardCode ? ` ${winning.standardCode}` : ''
    const limitText =
      typeof winning.numericLimit === 'number'
        ? `（限值 ${winning.numericLimit}${winning.unit ?? ''}）`
        : ''
    explanationParts.push(
      `按「区县 > 市级 > 省级 > 国标/行标 > 单位内部」五层优先级裁决，首选 ${AUTHORITY_TIER_LABELS_ZH[winning.authorityTier]}${codeText}《${winning.title}》${limitText}。`
    )
  }
  if (distinctNumericLimits.size > 1) {
    explanationParts.push('检测到多级规范存在限值差异，已按属地细化与从严控制原则排定顺位。')
  }
  if (hasMismatchedRegion && projectRegion) {
    explanationParts.push(`已自动降权非「${projectRegion}」属地地方标准，避免跨省/跨市误用。`)
  }
  if (hasSuperseded) {
    explanationParts.push('输入中包含已废止版本，已剔除出首选依据。')
  }

  return {
    projectRegion,
    winning,
    ranked,
    hasConflict,
    explanation: explanationParts.join('')
  }
}
