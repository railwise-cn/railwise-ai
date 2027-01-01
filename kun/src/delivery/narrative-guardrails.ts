import {
  GuardrailReportV1,
  type GuardrailViolationV1,
  type ReportFieldProvenanceV1
} from '../contracts/engineering-report-host.js'
import {
  SURVEY_STANDARD_CLAUSES,
  normalizeStandardCode
} from '../engineering/survey-standards-catalog.js'
import {
  verifyCitationsInText,
  verifyCitationsOffline
} from '../knowledge/citation-verifier.js'

export interface EvaluateNarrativeGuardrailsInput {
  narrativeMarkdown: string
  groundedFields?: readonly ReportFieldProvenanceV1[]
  allowedNumbers?: readonly number[]
  allowedStandardCodes?: readonly string[]
  /**
   * When true, numeric engineering claims are strictly checked even if groundedFields is empty.
   * Defaults to true whenever groundedFields is non-empty.
   */
  enforceNumericGrounding?: boolean
  checkPublicKb?: boolean
  nowIso?: string
}

export interface DetectedConflictCandidate {
  fieldKey: string
  label: string
  unit?: string
  computedValue: number
  computedSourceRef: string
  draftedValue: number
  draftedMatchedText: string
  draftedExcerpt: string
  lineNumber: number
}

export interface NarrativeGuardrailEvaluation {
  report: GuardrailReportV1
  conflictCandidates: DetectedConflictCandidate[]
}

const FORBIDDEN_COMPLIANCE_PATTERNS: ReadonlyArray<{
  pattern: RegExp
  label: string
  suggestion: string
}> = [
  {
    pattern: /保证绝对安全|绝对安全|100\s*%\s*安全|百分百安全|零风险|万无一失/giu,
    label: '绝对安全/零风险承诺',
    suggestion: '工程监测仅能给出观测周期内的状态评价，请改为「当前工况受控、满足现行规范限值要求，仍须持续监测复核」。'
  },
  {
    pattern: /永久稳定|永不变形|不会发生任何变形|绝无安全隐患/giu,
    label: '永久稳定/无隐患断言',
    suggestion: '请改为「截至本次观测日期变形趋势趋于收敛，后续应结合施工工况继续跟踪」。'
  },
  {
    pattern: /替代(?:法定|注册)(?:验收|签章|签认|工程师|岩土工程师|测绘师)|具备法定签章效力|具有法律签认效力|可作为法定最终签认/giu,
    label: '越权法定签认表述',
    suggestion: '请明确标注「本报告为 AI 工程辅助分析结果，不替代注册岩土/测绘工程师与法定签章验收」。'
  },
  {
    pattern: /无需现场复核|无需人工复核|无需专家评审|保证通过(?:专家)?评审/giu,
    label: '免复核/包通过承诺',
    suggestion: '请改为「建议提交项目总工及责任工程师结合现场巡视资料复核确认」。'
  },
  {
    pattern: /\b(?:guaranteed\s+(?:100%|completely|absolutely)\s+safe|zero\s+risk|permanently\s+stable|replaces?\s+licensed\s+engineer)\b/gi,
    label: 'unauthorized absolute safety or statutory sign-off claim',
    suggestion: 'State clearly that AI engineering analysis is advisory and does not replace licensed engineer review or statutory sign-off.'
  }
]

const NEGATION_PREFIX_ZH_EN =
  /(?:不|非|不能|不得|并非|不可|严禁|绝不|无|切忌|避免|并非绝对|not\s+|never\s+|cannot\s+|can't\s+|does\s+not\s+|do\s+not\s+|no\s+)$/i

const LAZY_VAGUE_PATTERNS: ReadonlyArray<{
  pattern: RegExp
  suggestion: string
}> = [
  {
    pattern: /待补充|待填写|待核实|待确认|待完善|待提供/gu,
    suggestion: '请补齐对应实测数据、参数或说明，禁止保留未完成占位词。'
  },
  {
    pattern: /此处略|内容略|略去不表|（略）|\(略\)|详见现场|自行核对|自行补充|视情况而定（略）/gu,
    suggestion: '请给出具体的实测依据、规范条款或明确说明数据缺失原因。'
  },
  {
    pattern: /【待[^】\n]{0,16}】|\[待[^\]\n]{0,16}\]/gu,
    suggestion: '请替换所有中括号待填占位符为已核实内容。'
  },
  {
    pattern: /\b(?:TBD|TODO|FIXME|XXX)\b/g,
    suggestion: '请清除 TBD/TODO/FIXME/XXX 等未完成标记并填写正式工程内容。'
  },
  {
    pattern: /(?<!\|)_{4,}(?!\|)/g,
    suggestion: '请填写下划线空白栏位，不要留空占位。'
  }
]

const ENGINEERING_UNIT_PATTERN =
  /(?<![A-Za-z0-9_.-])([+-]?\d+(?:\.\d+)?)\s*(mm\/[d天次h]|mm|cm|kPa|MPa|kN\/m|kN|‰|%|με|℃|m\/s|(?<![A-Za-z])m(?![A-Za-z²³0-9]))/gu

const ENGINEERING_FACTOR_PATTERN =
  /(?<![A-Za-z0-9_])(K_?[swp]|F_?s|安全系数|抗隆起(?:安全)?系数|抗突涌(?:安全)?系数|抗管涌(?:安全)?系数|边坡稳定(?:安全)?系数)\s*(?:=|≈|为|达|≥|>=|≤|<=)\s*([+-]?\d+(?:\.\d+)?)/giu

const NON_MEASUREMENT_SPAN_PATTERNS: readonly RegExp[] = [
  // Standard codes like GB 50911-2013, JGJ 120-2012, DB33/T 1139-2017, T/CAGIS 20-2026
  /(?:DG\/TJ|T\/CECS|T\/CAGIS|T\/CSGPC|JGJ\/T|JGJ|GB\/T|GB|TB\/T|TB|CJJ\/T|CJJ|SL\/T|SL|CH\/T|CH|DB\d{2}\/T|DB\d{2})\s*\d{2,6}(?:-\d{2,4})?(?:\(\d{4}(?:年版)?\))?/gi,
  // Dates, timestamps, mileage chainages (K12+350, DK102+450.5)
  /\b20\d{2}[-/.年]\d{1,2}(?:[-/.月]\d{1,2}日?)?\b/gu,
  /\b[A-Z]{0,3}K\d+\+\d+(?:\.\d+)?\b/gi,
  // Clauses/tables/figures
  /第\s*\d+(?:\.\d+){0,3}\s*[条款章节期次表图]/gu,
  /[表图]\s*\d+(?:[.-]\d+){0,2}/gu,
  // Station/point identifiers like DB-01, JC-12, ZQT03, CX-5
  /\b[A-Z]{1,4}-?\d{1,4}\b/g
]

function canonicalUnit(unit?: string): string {
  if (!unit) return ''
  const trimmed = unit.trim()
  if (trimmed === 'mm/天' || trimmed === 'mm/日') return 'mm/d'
  if (trimmed === '毫米') return 'mm'
  if (trimmed === '米') return 'm'
  return trimmed.toLowerCase()
}

function maskSpans(line: string): string {
  let masked = line
  for (const pattern of NON_MEASUREMENT_SPAN_PATTERNS) {
    masked = masked.replace(pattern, (match) => ' '.repeat(match.length))
  }
  return masked
}

function numbersMatch(actual: number, expected: number, toleranceAbs?: number): boolean {
  const tol = typeof toleranceAbs === 'number'
    ? Math.max(0.001, toleranceAbs)
    : Math.max(0.05, Math.abs(expected) * 0.005)
  if (Math.abs(actual - expected) <= tol) return true
  // Engineering narratives frequently refer to magnitude of negative settlement (e.g. "沉降 12.4 mm" for -12.4 mm)
  if (Math.abs(Math.abs(actual) - Math.abs(expected)) <= tol) return true
  return false
}

function extractStandardToleranceNumbers(citedCodes: readonly string[]): number[] {
  const values: number[] = []
  const normalizedSet = new Set(citedCodes.map((code) => normalizeStandardCode(code)))
  for (const clause of SURVEY_STANDARD_CLAUSES) {
    if (!normalizedSet.has(normalizeStandardCode(clause.code))) continue
    if (!clause.tolerances) continue
    for (const raw of Object.values(clause.tolerances)) {
      if (typeof raw === 'number' && Number.isFinite(raw)) {
        values.push(raw)
      } else if (typeof raw === 'string') {
        const matches = raw.match(/\d+(?:\.\d+)?/g)
        if (matches) {
          for (const m of matches) {
            const parsed = Number(m)
            if (Number.isFinite(parsed)) values.push(parsed)
          }
        }
      }
    }
  }
  return values
}

function fieldKeywords(field: ReportFieldProvenanceV1): string[] {
  const tokens = new Set<string>()
  const rawParts = [field.label, field.fieldKey, ...(field.aliases ?? [])]
  for (const part of rawParts) {
    const clean = part.trim()
    if (!clean) continue
    tokens.add(clean.toLowerCase())
    for (const seg of clean.split(/[\s_/()（）:：,，-]+/)) {
      if (seg.length >= 2) tokens.add(seg.toLowerCase())
    }
  }
  return [...tokens]
}

function extractClauseAround(line: string, matchIndex: number): string {
  const delimiters = /[，,;；。！？!?\n]/
  let start = matchIndex
  while (start > 0 && !delimiters.test(line[start - 1]!)) {
    start -= 1
  }
  let end = matchIndex
  while (end < line.length && !delimiters.test(line[end]!)) {
    end += 1
  }
  return line.slice(start, end)
}

function findBestMatchingField(
  line: string,
  matchIndex: number,
  rawMatched: string,
  unit: string,
  groundedFields: readonly ReportFieldProvenanceV1[]
): ReportFieldProvenanceV1 | null {
  if (groundedFields.length === 0) return null
  const clauseText = extractClauseAround(line, matchIndex).toLowerCase()
  const rawLower = rawMatched.toLowerCase()
  const normUnit = canonicalUnit(unit)

  let bestField: ReportFieldProvenanceV1 | null = null
  let bestScore = 0
  for (const field of groundedFields) {
    let score = 0
    const fieldUnit = canonicalUnit(field.unit)
    if (normUnit && fieldUnit && normUnit === fieldUnit) {
      score += 2
    } else if (normUnit && fieldUnit && normUnit !== fieldUnit) {
      continue
    }
    for (const kw of fieldKeywords(field)) {
      if (kw.length < 2) continue
      // Direct symbol/alias inside the matched token itself (e.g. "kw=1.25" -> alias "kw") gets highest priority
      if (rawLower.includes(kw)) {
        score += 10 + Math.min(6, kw.length)
      } else if (clauseText.includes(kw)) {
        score += Math.min(6, kw.length)
      }
    }
    if (score > bestScore) {
      bestScore = score
      bestField = field
    }
  }

  // Require genuine keyword overlap in the same clause so unrelated
  // fabricated metrics sharing the same unit (e.g. "水平位移 42.7 mm" vs "最大累计沉降")
  // are flagged as standalone UNGROUNDED_NUMBER violations rather than false field conflicts.
  if (bestField && bestScore >= 4) return bestField
  return null
}

function checkGuardrailsCore(
  input: EvaluateNarrativeGuardrailsInput,
  citationReport: ReturnType<typeof verifyCitationsOffline>
): NarrativeGuardrailEvaluation {
  const narrative = input.narrativeMarkdown ?? ''
  const groundedFields = input.groundedFields ?? []
  const enforceNumericGrounding = input.enforceNumericGrounding ?? groundedFields.length > 0
  const allowedCodeSet = new Set(
    (input.allowedStandardCodes ?? []).map((code) => normalizeStandardCode(code))
  )

  const violations: GuardrailViolationV1[] = []
  const conflictCandidates: DetectedConflictCandidate[] = []
  let seq = 0
  const nextId = (prefix: string): string => `${prefix}_${++seq}`

  // 1. UNVERIFIED_CITATION (Layer 4 — also provides active standard tolerances for Layer 1)
  const verifiedActiveCodes: string[] = []
  for (const item of citationReport.items) {
    if (item.status === 'verified_active' || item.status === 'verified_standard_clause_unindexed') {
      if (item.normalizedCode) verifiedActiveCodes.push(item.normalizedCode)
      continue
    }
    if (item.status === 'verified_public_kb') {
      if (item.normalizedCode) verifiedActiveCodes.push(item.normalizedCode)
      continue
    }
    if (item.normalizedCode && allowedCodeSet.has(normalizeStandardCode(item.normalizedCode))) {
      verifiedActiveCodes.push(item.normalizedCode)
      continue
    }
    if (item.status === 'superseded') {
      violations.push({
        id: nextId('cite'),
        kind: 'UNVERIFIED_CITATION',
        severity: 'blocking',
        matchedText: item.rawText,
        message: `引用了已废止标准「${item.normalizedCode ?? item.rawText}」：${item.message}`,
        suggestion: item.replacementSuggestion ?? (item.replacementCode ? `请替换为现行标准 ${item.replacementCode}。` : undefined),
        standardCode: item.normalizedCode,
        replacementCode: item.replacementCode
      })
    } else if (item.status === 'unverified_fabricated') {
      violations.push({
        id: nextId('cite'),
        kind: 'UNVERIFIED_CITATION',
        severity: 'blocking',
        matchedText: item.rawText,
        message: `未核验或疑似编造的规范引用「${item.normalizedCode ?? item.rawText}」：${item.message}`,
        suggestion: '请核实规范编号与全称，仅引用现行有效国家/行业/地方标准或已导入知识库的标准文件。',
        standardCode: item.normalizedCode
      })
    }
  }

  // Build grounded numeric pool (groundedFields + allowedNumbers + tolerances from verified standards)
  const groundedPool: Array<{ value: number; toleranceAbs?: number; unit?: string }> = []
  for (const field of groundedFields) {
    groundedPool.push({
      value: field.computedValue,
      toleranceAbs: field.toleranceAbs,
      unit: field.unit
    })
  }
  for (const num of input.allowedNumbers ?? []) {
    if (Number.isFinite(num)) groundedPool.push({ value: num })
  }
  for (const num of extractStandardToleranceNumbers(verifiedActiveCodes)) {
    groundedPool.push({ value: num })
  }

  const lines = narrative.split(/\r?\n/)
  let currentHeading: string | undefined
  let inCodeFence = false

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    const lineNumber = i + 1
    const trimmed = line.trim()

    if (/^```/.test(trimmed)) {
      inCodeFence = !inCodeFence
      continue
    }
    if (inCodeFence) continue

    const headingMatch = trimmed.match(/^#{1,6}\s+(.+)$/)
    if (headingMatch) {
      currentHeading = headingMatch[1]!.trim()
    }

    // 2. FORBIDDEN_COMPLIANCE_WORD
    for (const rule of FORBIDDEN_COMPLIANCE_PATTERNS) {
      rule.pattern.lastIndex = 0
      let match: RegExpExecArray | null
      while ((match = rule.pattern.exec(line)) !== null) {
        const prefix = line.slice(Math.max(0, match.index - 14), match.index)
        if (NEGATION_PREFIX_ZH_EN.test(prefix)) continue
        violations.push({
          id: nextId('comp'),
          kind: 'FORBIDDEN_COMPLIANCE_WORD',
          severity: 'blocking',
          matchedText: match[0]!,
          message: `检测到违规合规承诺表述「${match[0]!}」（${rule.label}）。`,
          suggestion: rule.suggestion,
          sectionHeading: currentHeading,
          lineNumber
        })
      }
    }

    // 3. LAZY_VAGUE_PHRASE
    for (const rule of LAZY_VAGUE_PATTERNS) {
      rule.pattern.lastIndex = 0
      let match: RegExpExecArray | null
      while ((match = rule.pattern.exec(line)) !== null) {
        // Ignore pure Markdown horizontal rule lines like `____`
        if (/^_{3,}$/.test(trimmed)) continue
        violations.push({
          id: nextId('lazy'),
          kind: 'LAZY_VAGUE_PHRASE',
          severity: 'blocking',
          matchedText: match[0]!,
          message: `检测到敷衍/未填占位表述「${match[0]!}」。`,
          suggestion: rule.suggestion,
          sectionHeading: currentHeading,
          lineNumber
        })
      }
    }

    // 4. UNGROUNDED_NUMBER
    if (enforceNumericGrounding && !headingMatch) {
      const masked = maskSpans(line)
      const seenOffsetsOnLine = new Set<number>()

      const inspectNumericClaim = (
        rawMatched: string,
        numericValue: number,
        unit: string,
        offset: number
      ): void => {
        if (!Number.isFinite(numericValue)) return
        if (seenOffsetsOnLine.has(offset)) return
        seenOffsetsOnLine.add(offset)

        const normUnit = canonicalUnit(unit)
        const isThresholdComparison =
          /[≥≤><]/.test(rawMatched) ||
          /(?:限值|控制值|允许值|报警值|预警值|不应小于|不应大于|不小于|不大于)/.test(
            line.slice(Math.max(0, offset - 12), offset)
          )

        // When expressing a standard threshold/limit (e.g. "满足规范限值 Ks>=1.8"),
        // verify against the grounded tolerance/number pool directly instead of forcing a field conflict.
        if (isThresholdComparison) {
          const matchedLimit = groundedPool.some((entry) => {
            const entryUnit = canonicalUnit(entry.unit)
            if (normUnit && entryUnit && normUnit !== entryUnit) return false
            return numbersMatch(numericValue, entry.value, entry.toleranceAbs)
          })
          if (matchedLimit) return
        }

        // Check if this value matches a specific associated field FIRST (so if two fields exist with
        // different values, quoting field A's value under field B's label still gets caught!).
        const matchedField = findBestMatchingField(line, offset, rawMatched, unit, groundedFields)
        if (matchedField) {
          if (numbersMatch(numericValue, matchedField.computedValue, matchedField.toleranceAbs)) {
            return
          }
          violations.push({
            id: nextId('num'),
            kind: 'UNGROUNDED_NUMBER',
            severity: 'blocking',
            matchedText: rawMatched,
            message: `字段「${matchedField.label}」叙述值（${rawMatched}）与确定性计算/实测值（${matchedField.computedValue}${matchedField.unit ? ` ${matchedField.unit}` : ''}）不一致。`,
            suggestion: `请核对来源 ${matchedField.sourceRef}，或在冲突裁决面板中选择采纳计算值或填写人工修订依据。`,
            sectionHeading: currentHeading,
            lineNumber,
            fieldKey: matchedField.fieldKey,
            unit: matchedField.unit ?? (unit || undefined),
            expectedValue: matchedField.computedValue,
            actualValue: numericValue
          })
          conflictCandidates.push({
            fieldKey: matchedField.fieldKey,
            label: matchedField.label,
            unit: matchedField.unit ?? (unit || undefined),
            computedValue: matchedField.computedValue,
            computedSourceRef: matchedField.sourceRef,
            draftedValue: numericValue,
            draftedMatchedText: rawMatched,
            draftedExcerpt: trimmed.slice(0, 220),
            lineNumber
          })
          return
        }

        // Otherwise check against the overall grounded pool (allowing unit-compatible or dimensionless pool items)
        const matchedAny = groundedPool.some((entry) => {
          const entryUnit = canonicalUnit(entry.unit)
          if (normUnit && entryUnit && normUnit !== entryUnit) return false
          return numbersMatch(numericValue, entry.value, entry.toleranceAbs)
        })
        if (!matchedAny) {
          violations.push({
            id: nextId('num'),
            kind: 'UNGROUNDED_NUMBER',
            severity: 'blocking',
            matchedText: rawMatched,
            message: `工程数值「${rawMatched}」未在计算台账、实测数据集或已核验规范限值中找到溯源依据。`,
            suggestion: '请确认该数值源自已登记的计算成果或监测记录，严禁凭空编造工程指标。',
            sectionHeading: currentHeading,
            lineNumber,
            ...(unit ? { unit } : {}),
            actualValue: numericValue
          })
        }
      }

      ENGINEERING_UNIT_PATTERN.lastIndex = 0
      let unitMatch: RegExpExecArray | null
      while ((unitMatch = ENGINEERING_UNIT_PATTERN.exec(masked)) !== null) {
        const value = Number(unitMatch[1])
        const unit = unitMatch[2]!.trim()
        inspectNumericClaim(unitMatch[0]!.trim(), value, unit, unitMatch.index)
      }

      ENGINEERING_FACTOR_PATTERN.lastIndex = 0
      let factorMatch: RegExpExecArray | null
      while ((factorMatch = ENGINEERING_FACTOR_PATTERN.exec(masked)) !== null) {
        const value = Number(factorMatch[2])
        inspectNumericClaim(factorMatch[0]!.trim(), value, '', factorMatch.index)
      }
    }
  }

  const blockingCount = violations.filter((v) => v.severity === 'blocking').length
  const warningCount = violations.filter((v) => v.severity === 'warning').length
  const report = GuardrailReportV1.parse({
    schemaVersion: 1,
    passed: blockingCount === 0,
    blockingCount,
    warningCount,
    violations,
    checkedAt: input.nowIso ?? new Date().toISOString()
  })

  return { report, conflictCandidates }
}

/** Synchronous offline 4-layer deterministic guardrail evaluation. */
export function evaluateNarrativeGuardrailsSync(
  input: EvaluateNarrativeGuardrailsInput
): NarrativeGuardrailEvaluation {
  const citationReport = verifyCitationsOffline(input.narrativeMarkdown ?? '')
  return checkGuardrailsCore(input, citationReport)
}

/** Async 4-layer guardrail evaluation supporting optional live `kb.railwise.cn` citation verification. */
export async function evaluateNarrativeGuardrails(
  input: EvaluateNarrativeGuardrailsInput
): Promise<NarrativeGuardrailEvaluation> {
  const citationReport = input.checkPublicKb
    ? await verifyCitationsInText(input.narrativeMarkdown ?? '', { checkPublicKb: true })
    : verifyCitationsOffline(input.narrativeMarkdown ?? '')
  return checkGuardrailsCore(input, citationReport)
}
