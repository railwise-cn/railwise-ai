import type {
  CitationAuditReportV1,
  CitationCheckItemV1
} from '../contracts/knowledge-library.js'
import {
  SURVEY_STANDARDS_CATALOG_VERSION,
  extractSectionFromCitation,
  extractStandardCodesFromText,
  findSurveyStandardByTitle,
  formatCanonicalCitation,
  normalizeStandardCode,
  verifyStandardCitation
} from '../engineering/survey-standards-catalog.js'
import { searchPublicKb } from './public-kb-adapter.js'

export interface ExtractedCitationCandidate {
  rawText: string
  kind: 'standard_code' | 'book_title'
  normalizedCode?: string
  title?: string
  section?: string
}

export interface VerifyCitationsOptions {
  checkPublicKb?: boolean
  baseUrl?: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
  maxPublicLookups?: number
}

const BOOK_TITLE_STANDARD_PATTERN =
  /《([^《》\n]{3,48}?(?:规范|标准|规程|导则|指南|规定)(?:\([^)\n]{1,16}\))?)》[*_`]*?(?:\s*\(\s*[*_`]*?([^()\n]{4,40}(?:\(\d{4}(?:年版)?\))?)[*_`]*?\s*\))?(?:\s*第\s*([0-9]+(?:\.[0-9]+){0,3})\s*[条款表]?)?/gu

const CODE_WITH_SECTION_PATTERN =
  /(?<![A-Za-z0-9/])((?:DG\/TJ\s*\d{2}-\d{1,6}(?:-\d{4})?|T\/CECS\s*\d{1,6}(?:-(?:\d{4}|\d{2}))?|(?:JGJ\/T|JGJ|SL\/T|SL)\s*\d{1,6}(?:-(?:\d{4}|\d{2}))?(?:\(\d{4}(?:年版)?\))?|(?:GB\/T|GB|TB\/T|TB|CJJ\/T|CJJ|CJ\/T|CJ|JTG\/T|JTG|JTS\/T|JTS|JTJ|DL\/T|DL|YD\/T|CH\/T|CH|CECS|DB\d{2}\/T|DB\d{2})\s*\d{2,6}(?:-(?:\d{4}|\d{2}))?(?:\(\d{4}(?:年版)?\))?))(?:\s*[*_`）)]+)?(?:\s*(?:(?:第\s*([0-9]+(?:\.[0-9]+){0,3})\s*[条款表]?)|(?:(?:clause|section|article|§)\s*([0-9]+(?:\.[0-9]+){0,3}))))?/gi

/** Ignore obvious non-standard memory/storage sizes like "GB 16" / "GB 256" when no year or 4+ digit code is given. */
function isPlausibleStandardCode(code: string): boolean {
  const m = code.match(/^GB\s+(\d+)$/)
  if (m && m[1]!.length < 4) return false
  return true
}

/** Fast pre-check so UI / hosts skip empty or non-regulatory text with zero overhead. */
export function mayContainStandardCitations(text: string): boolean {
  if (!text || text.length < 4) return false
  if (/(?:T\/CECS|CECS|GB\/T|GB|TB\/T|TB|CJJ\/T|CJJ|CJ\/T|CJ|JGJ\/T|JGJ|JTG\/T|JTG|JTS\/T|JTS|JTJ|DL\/T|DL|YD\/T|SL\/T|SL|CH\/T|CH|DB\d{2}(?:\/T)?|DG\/TJ)\s*\d/i.test(text)) {
    return true
  }
  return /《[^《》\n]{3,48}?(?:规范|标准|规程|导则|指南|规定)/u.test(text)
}

export function extractCitationsFromText(text: string): ExtractedCitationCandidate[] {
  if (!text || !mayContainStandardCitations(text)) return []
  const normalizedText = text.normalize('NFKC').replace(/[—–−]/g, '-')
  const results: ExtractedCitationCandidate[] = []
  const seenCodes = new Set<string>()
  const seenTitles = new Set<string>()

  // 1. Extract book-title citations first (capturing paired standard code & section when present).
  BOOK_TITLE_STANDARD_PATTERN.lastIndex = 0
  let titleMatch: RegExpExecArray | null
  while ((titleMatch = BOOK_TITLE_STANDARD_PATTERN.exec(normalizedText)) !== null) {
    const rawText = titleMatch[0]!.trim()
    const title = titleMatch[1]!.trim()
    const parenContent = titleMatch[2]?.trim()
    const sectionFromPattern = titleMatch[3]?.trim()
    const codesInParen = parenContent ? extractStandardCodesFromText(parenContent).filter(isPlausibleStandardCode) : []

    if (codesInParen.length > 0) {
      const code = codesInParen[0]!
      const key = `${code}|${sectionFromPattern ?? ''}`
      if (!seenCodes.has(key)) {
        seenCodes.add(key)
        seenCodes.add(`${code}|`)
        seenTitles.add(title.replace(/\s+/g, ''))
        results.push({
          rawText,
          kind: 'standard_code',
          normalizedCode: code,
          title,
          ...(sectionFromPattern ? { section: sectionFromPattern } : {})
        })
      }
      continue
    }

    const titleKey = title.replace(/\s+/g, '')
    if (!seenTitles.has(titleKey)) {
      seenTitles.add(titleKey)
      results.push({
        rawText,
        kind: 'book_title',
        title,
        ...(sectionFromPattern ? { section: sectionFromPattern } : {})
      })
    }
  }

  // 2. Extract standalone standard codes not already captured with a book title.
  CODE_WITH_SECTION_PATTERN.lastIndex = 0
  let codeMatch: RegExpExecArray | null
  while ((codeMatch = CODE_WITH_SECTION_PATTERN.exec(normalizedText)) !== null) {
    const rawCode = codeMatch[1]!.trim()
    const code = normalizeStandardCode(rawCode)
    if (!isPlausibleStandardCode(code)) continue
    const section = codeMatch[2]?.trim() || codeMatch[3]?.trim() || extractSectionFromCitation(codeMatch[0]!)
    const exactKey = `${code}|${section ?? ''}`
    if (seenCodes.has(exactKey) || (!section && seenCodes.has(`${code}|`))) continue
    seenCodes.add(exactKey)
    seenCodes.add(`${code}|`)
    results.push({
      rawText: codeMatch[0]!.trim().replace(/[*_`）)]+$/, ''),
      kind: 'standard_code',
      normalizedCode: code,
      ...(section ? { section } : {})
    })
  }

  return results
}

function evaluateCandidateOffline(candidate: ExtractedCitationCandidate): CitationCheckItemV1 {
  if (candidate.kind === 'standard_code' && candidate.normalizedCode) {
    const checked = verifyStandardCitation({
      code: candidate.normalizedCode,
      ...(candidate.section ? { section: candidate.section } : {})
    })
    if (checked.status === 'superseded') {
      return {
        rawText: candidate.rawText,
        kind: 'standard_code',
        normalizedCode: checked.normalizedCode,
        ...(candidate.title ? { title: candidate.title } : {}),
        ...(candidate.section ? { section: candidate.section } : {}),
        status: 'superseded',
        ...(checked.supersededBy ? { replacementCode: checked.supersededBy } : {}),
        ...(checked.replacementTitle ? { replacementTitle: checked.replacementTitle } : {}),
        ...(checked.replacementSuggestion ? { replacementSuggestion: checked.replacementSuggestion } : {}),
        message: checked.message
      }
    }
    if (checked.status === 'active') {
      return {
        rawText: candidate.rawText,
        kind: 'standard_code',
        normalizedCode: checked.normalizedCode,
        title: checked.standard?.title ?? candidate.title,
        ...(candidate.section ? { section: candidate.section } : {}),
        status: 'verified_active',
        ...(checked.canonicalCitation ? { canonicalCitation: checked.canonicalCitation } : {}),
        message: checked.message
      }
    }
    if (checked.standardFound && candidate.section) {
      const title = checked.standard?.title ?? candidate.title ?? checked.normalizedCode
      const canonical = formatCanonicalCitation(title, checked.normalizedCode, candidate.section)
      return {
        rawText: candidate.rawText,
        kind: 'standard_code',
        normalizedCode: checked.normalizedCode,
        title,
        section: candidate.section,
        status: 'verified_standard_clause_unindexed',
        canonicalCitation: canonical,
        message: `现行规范《${title}》（${checked.normalizedCode}）有效；离线核心条文库暂未收录第 ${candidate.section} 条，请核对规范原文。`
      }
    }
    return {
      rawText: candidate.rawText,
      kind: 'standard_code',
      normalizedCode: checked.normalizedCode,
      ...(candidate.title ? { title: candidate.title } : {}),
      ...(candidate.section ? { section: candidate.section } : {}),
      status: 'unverified_fabricated',
      message: checked.message
    }
  }

  // Book title without explicit standard code
  const title = candidate.title ?? candidate.rawText
  const byTitle = findSurveyStandardByTitle(title)
  if (byTitle.active) {
    const checked = verifyStandardCitation({
      code: byTitle.active.code,
      ...(candidate.section ? { section: candidate.section } : {})
    })
    const canonical = formatCanonicalCitation(byTitle.active.title, byTitle.active.code, candidate.section)
    if (candidate.section && checked.status === 'not_found') {
      return {
        rawText: candidate.rawText,
        kind: 'book_title',
        normalizedCode: byTitle.active.code,
        title: byTitle.active.title,
        section: candidate.section,
        status: 'verified_standard_clause_unindexed',
        canonicalCitation: canonical,
        message: `现行规范《${byTitle.active.title}》（${byTitle.active.code}）有效；离线核心条文库暂未收录第 ${candidate.section} 条，请核对规范原文。`
      }
    }
    return {
      rawText: candidate.rawText,
      kind: 'book_title',
      normalizedCode: byTitle.active.code,
      title: byTitle.active.title,
      ...(candidate.section ? { section: candidate.section } : {}),
      status: 'verified_active',
      canonicalCitation: canonical,
      message: checked.clause
        ? checked.message
        : `已匹配现行有效离线标准：${canonical}。`
    }
  }
  if (byTitle.superseded) {
    return {
      rawText: candidate.rawText,
      kind: 'book_title',
      normalizedCode: byTitle.superseded.code,
      title: byTitle.superseded.title,
      ...(candidate.section ? { section: candidate.section } : {}),
      status: 'superseded',
      replacementCode: byTitle.superseded.supersededBy,
      replacementTitle: byTitle.superseded.replacementTitle,
      replacementSuggestion: `请将已废止规范《${byTitle.superseded.title}》（${byTitle.superseded.code}）替换为现行有效版本《${byTitle.superseded.replacementTitle}》（${byTitle.superseded.supersededBy}）。`,
      message: byTitle.superseded.reason
    }
  }
  return {
    rawText: candidate.rawText,
    kind: 'book_title',
    title,
    ...(candidate.section ? { section: candidate.section } : {}),
    status: 'unverified_fabricated',
    message: `离线规范目录未收录《${title}》，请核验权威标准原文，谨防编造或混淆规范名称。`
  }
}

function deduplicateEvaluatedItems(items: CitationCheckItemV1[]): CitationCheckItemV1[] {
  const out: CitationCheckItemV1[] = []
  const seen = new Set<string>()
  const codesWithSection = new Set(
    items.filter((i) => i.normalizedCode && i.section).map((i) => i.normalizedCode!)
  )
  for (const item of items) {
    if (item.normalizedCode && !item.section && codesWithSection.has(item.normalizedCode)) {
      continue
    }
    const key = item.normalizedCode
      ? `code:${item.normalizedCode}|${item.section ?? ''}`
      : `title:${(item.title ?? item.rawText).replace(/\s+/g, '')}|${item.section ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item)
  }
  return out
}

function summarizeReport(items: CitationCheckItemV1[], checkedPublicKb: boolean): CitationAuditReportV1 {
  const deduped = deduplicateEvaluatedItems(items)
  let verifiedActive = 0
  let clauseUnindexed = 0
  let verifiedPublicKb = 0
  let superseded = 0
  let unverifiedFabricated = 0
  for (const item of deduped) {
    if (item.status === 'verified_active') verifiedActive += 1
    else if (item.status === 'verified_standard_clause_unindexed') clauseUnindexed += 1
    else if (item.status === 'verified_public_kb') verifiedPublicKb += 1
    else if (item.status === 'superseded') superseded += 1
    else unverifiedFabricated += 1
  }
  return {
    schemaVersion: 1,
    catalogVersion: SURVEY_STANDARDS_CATALOG_VERSION,
    checkedPublicKb,
    total: deduped.length,
    verifiedActive,
    clauseUnindexed,
    verifiedPublicKb,
    superseded,
    unverifiedFabricated,
    hasIssues: superseded > 0 || unverifiedFabricated > 0,
    items: deduped
  }
}

/** Pure offline deterministic verification against the 23 active + 12 superseded standards catalog. */
export function verifyCitationsOffline(text: string): CitationAuditReportV1 {
  const candidates = extractCitationsFromText(text)
  const items = candidates.map(evaluateCandidateOffline)
  return summarizeReport(items, false)
}

function publicResultMatchesCitation(
  hit: { title: string; snippet: string; sources: Array<{ title: string }> },
  item: CitationCheckItemV1
): boolean {
  const haystack = [hit.title, hit.snippet, ...hit.sources.map((s) => s.title)]
    .join(' ')
    .normalize('NFKC')
    .replace(/[—–−]/g, '-')
    .toUpperCase()
  if (item.normalizedCode) {
    const compactCode = item.normalizedCode.replace(/\s+/g, '')
    const compactHaystack = haystack.replace(/\s+/g, '')
    return compactHaystack.includes(compactCode)
  }
  if (item.title) {
    const cleanTitle = item.title.replace(/\s+/g, '').toUpperCase()
    return cleanTitle.length >= 4 && haystack.replace(/\s+/g, '').includes(cleanTitle)
  }
  return false
}

/**
 * Full citation verifier: checks offline catalog first, then optionally cross-verifies
 * unknown standards against live `kb.railwise.cn/api/v1/search` without fabricating clauses.
 */
export async function verifyCitationsInText(
  text: string,
  options: VerifyCitationsOptions = {}
): Promise<CitationAuditReportV1> {
  const candidates = extractCitationsFromText(text)
  const items = deduplicateEvaluatedItems(candidates.map(evaluateCandidateOffline))
  const checkPublicKb = options.checkPublicKb === true
  const maxPublicLookups = Math.max(0, Math.min(8, options.maxPublicLookups ?? 5))

  if (!checkPublicKb || maxPublicLookups === 0) {
    return summarizeReport(items, false)
  }

  const pendingTargets: Array<{ index: number; item: CitationCheckItemV1; query: string }> = []
  for (let i = 0; i < items.length && pendingTargets.length < maxPublicLookups; i += 1) {
    const current = items[i]!
    if (current.status !== 'unverified_fabricated') continue
    const query = current.normalizedCode ?? current.title
    if (!query) continue
    pendingTargets.push({ index: i, item: current, query })
  }

  await Promise.all(
    pendingTargets.map(async ({ index, item: current, query }) => {
      const kb = await searchPublicKb({
        query,
        limit: 4,
        domain: 'engineering',
        baseUrl: options.baseUrl,
        timeoutMs: options.timeoutMs ?? 2_500,
        fetchImpl: options.fetchImpl
      })
      const matched = kb.results.find((hit) => publicResultMatchesCitation(hit, current))
      if (matched) {
        const canonical = current.normalizedCode && current.title
          ? formatCanonicalCitation(current.title, current.normalizedCode, current.section)
          : current.canonicalCitation
        items[index] = {
          ...current,
          status: 'verified_public_kb',
          ...(canonical ? { canonicalCitation: canonical } : {}),
          publicUrl: matched.url,
          publicTitle: matched.title,
          reviewStatus: matched.reviewStatus,
          message: `已在 RailWise 公开工程知识库中检索到关联条目《${matched.title}》（${matched.reviewStatus === 'reviewed' ? '已复核' : '待专业复核'}），建议结合原文条款核对。`
        }
      }
    })
  )

  return summarizeReport(items, true)
}
