/**
 * Operational Monitoring 13-Category Standard Archive Builder
 * （城市轨道交通运营期结构监测 13 大类标准归档与自检引擎）
 *
 * Implements the 13-category operational monitoring archive taxonomy,
 * deterministic categorization, FIPS 180-4 SHA-256 digest verification,
 * completeness auditing, Markdown self-check checklist generation (`归档自检清单.md`),
 * and disk archive directory tree materialization (`materializeOperationalArchiveTree`).
 *
 * Browser-safe for `auditOperationalArchive` (pure TypeScript SHA-256, zero top-level node:* imports)
 * while `materializeOperationalArchiveTree` loads `node:fs/promises` and `node:path` on demand in Node.
 */

export const OPERATIONAL_ARCHIVE_CATEGORY_IDS = [
  '01_合同与任务书',
  '02_实施方案与评审',
  '03_基准网联测资料',
  '04_测点埋设与验收',
  '05_初始值观测成果',
  '06_仪器检定与i角检校',
  '07_外业原始观测手簿',
  '08_平差与数据处理',
  '09_监测期报与快报',
  '10_预警报警与消警记录',
  '11_现场巡视与影像',
  '12_阶段总结与年报',
  '13_归档移交清册'
] as const

export type OperationalArchiveCategoryId = (typeof OPERATIONAL_ARCHIVE_CATEGORY_IDS)[number]

export interface OperationalArchiveCategorySpec {
  id: OperationalArchiveCategoryId
  code: string
  titleZh: string
  mandatory: boolean
  descriptionZh: string
  expectedArtifactsZh: string
}

export const OPERATIONAL_ARCHIVE_CATEGORIES: readonly OperationalArchiveCategorySpec[] = [
  {
    id: '01_合同与任务书',
    code: '01',
    titleZh: '合同与任务书',
    mandatory: true,
    descriptionZh: '监测委托合同、任务书、中标通知书、监测单位及人员资质文件。',
    expectedArtifactsZh: '合同扫描件、委托任务书、单位测绘资质与注册测绘师证'
  },
  {
    id: '02_实施方案与评审',
    code: '02',
    titleZh: '实施方案与评审',
    mandatory: true,
    descriptionZh: '监测实施方案、内审纪要、专家评审意见及逐条回复、技术交底记录。',
    expectedArtifactsZh: '最终版监测实施方案、专家评审意见表、评审回复说明、安全技术交底'
  },
  {
    id: '03_基准网联测资料',
    code: '03',
    titleZh: '基准网联测资料',
    mandatory: true,
    descriptionZh: '平面与高程首级基准网/工作基点联测报告、稳定性分析及起算成果确认。',
    expectedArtifactsZh: '高程/平面控制网联测报告、基准点稳定性判别表（|ΔH|≤2√2·m0）'
  },
  {
    id: '04_测点埋设与验收',
    code: '04',
    titleZh: '测点埋设与验收',
    mandatory: true,
    descriptionZh: '测点布设图、埋设记录、点之记、原点号与重测点号映射及多方验收签认表。',
    expectedArtifactsZh: '测点布设平面图、埋设记录表、现场验收签字表、点号映射表'
  },
  {
    id: '05_初始值观测成果',
    code: '05',
    titleZh: '初始值观测成果',
    mandatory: true,
    descriptionZh: '人工及自动化初始值独立观测成果（3次独立观测中数）与开测审批表。',
    expectedArtifactsZh: '初始值报告、3次独立观测原始表、初始值审批表'
  },
  {
    id: '06_仪器检定与i角检校',
    code: '06',
    titleZh: '仪器检定与i角检校',
    mandatory: true,
    descriptionZh: '水准仪、全站仪、三维激光扫描仪计量检定证书、i角检验记录与仪器维护台账。',
    expectedArtifactsZh: '计量检定证书（有效期内）、水准仪i角检验记录（≤15″）、全站仪检核表'
  },
  {
    id: '07_外业原始观测手簿',
    code: '07',
    titleZh: '外业原始观测手簿',
    mandatory: true,
    descriptionZh: '数字水准/全站仪/三维激光扫描原始导出文件及外业手簿（不可改原始档）。',
    expectedArtifactsZh: '.gsi/.dat/.lev/.raw 原始观测手簿、.fls/.e57/.las 扫描站点云'
  },
  {
    id: '08_平差与数据处理',
    code: '08',
    titleZh: '平差与数据处理',
    mandatory: true,
    descriptionZh: '科傻(COSA)或严密平差工程文件、平差报告、单位权中误差与闭合差校核记录。',
    expectedArtifactsZh: '.in1/.in2/.csg/.adj 平差工程文件、严密平差报告、精度评定表'
  },
  {
    id: '09_监测期报与快报',
    code: '09',
    titleZh: '监测期报与快报',
    mandatory: true,
    descriptionZh: '周期监测日报、周报、月报、期监测报告、穿越期高频快报及成果表/曲线图。',
    expectedArtifactsZh: '期监测报告（Word+PDF）、沉降/收敛/位移成果表、时序曲线图、穿越快报'
  },
  {
    id: '10_预警报警与消警记录',
    code: '10',
    titleZh: '预警报警与消警记录',
    mandatory: false,
    descriptionZh: '预警单、报警单、加密观测记录、原因专题说明及消警闭合确认（无预警时可附零预警声明）。',
    expectedArtifactsZh: '预警/报警快报及回执、复测核查单、消警备案确认表'
  },
  {
    id: '11_现场巡视与影像',
    code: '11',
    titleZh: '现场巡视与影像',
    mandatory: true,
    descriptionZh: '隧道/车站/保护区结构巡视报表、裂缝渗漏普查台账及带位置/时间的现场影像。',
    expectedArtifactsZh: '巡视巡查报表、结构病害普查记录、现场照片/影像资料'
  },
  {
    id: '12_阶段总结与年报',
    code: '12',
    titleZh: '阶段总结与年报',
    mandatory: false,
    descriptionZh: '阶段性监测总结、年度报告、停测申请及完工闭环总结报告（按合同节点归档）。',
    expectedArtifactsZh: '年度监测总结报告、阶段分析报告、停测确认单'
  },
  {
    id: '13_归档移交清册',
    code: '13',
    titleZh: '归档移交清册',
    mandatory: true,
    descriptionZh: '全套电子及纸质档案移交清册、SHA-256 校验清单、归档自检清单及双方签认单。',
    expectedArtifactsZh: '归档清单.json、归档自检清单.md、移交签认表'
  }
]

export interface OperationalArchiveFileInput {
  fileName: string
  /** Optional relative path hint (e.g. '07_外业原始观测手簿/2026-06/L1.gsi'). */
  relativePath?: string
  /** Optional explicit category ID or 2-digit code ('01'..'13'). */
  categoryId?: OperationalArchiveCategoryId | string
  /** Optional MIME type or semantic type hint. */
  fileType?: string
  /** Optional UTF-8 text content for SHA-256 calculation and materialization. */
  text?: string
  /** Optional raw binary bytes for SHA-256 calculation and materialization. */
  bytes?: Uint8Array
  /** Optional precomputed SHA-256 hex digest when bytes/text are not supplied. */
  sha256?: string
  /** Optional size in bytes when bytes/text are not supplied. */
  sizeBytes?: number
}

export interface AuditedArchiveFileEntry {
  fileName: string
  relativePath: string
  categoryId: OperationalArchiveCategoryId | 'uncategorized'
  categorizedBy: 'explicit' | 'path-prefix' | 'rule' | 'uncategorized'
  sha256?: string
  sizeBytes?: number
  hasContent: boolean
}

export interface ArchiveCategoryAuditStatus {
  id: OperationalArchiveCategoryId
  code: string
  titleZh: string
  mandatory: boolean
  fileCount: number
  hashedFileCount: number
  status: 'complete' | 'missing-mandatory' | 'optional-empty'
  files: AuditedArchiveFileEntry[]
}

export interface OperationalArchiveAuditResult {
  projectName: string
  auditedAtIso: string
  totalCategoryCount: number
  mandatoryCategoryCount: number
  coveredCategoryCount: number
  coveredMandatoryCount: number
  /** Percentage of all 13 standard archive categories covered (0..100). */
  completenessPct: number
  /** Percentage of mandatory archive categories covered (0..100). */
  mandatoryCompletenessPct: number
  readyForHandover: boolean
  totalFileCount: number
  hashedFileCount: number
  missingMandatoryCategories: OperationalArchiveCategoryId[]
  missingOptionalCategories: OperationalArchiveCategoryId[]
  categories: ArchiveCategoryAuditStatus[]
  files: AuditedArchiveFileEntry[]
  uncategorizedFiles: AuditedArchiveFileEntry[]
  selfCheckMarkdown: string
}

export interface MaterializedArchiveFileRecord {
  categoryId: OperationalArchiveCategoryId
  fileName: string
  relativePath: string
  absolutePath: string
  sha256: string
  sizeBytes: number
  generated: boolean
}

export interface MaterializedOperationalArchiveResult {
  schemaVersion: 1
  projectName: string
  targetRootDir: string
  createdAtIso: string
  createdDirectories: string[]
  manifestPath: string
  manifestSha256: string
  selfCheckPath: string
  selfCheckSha256: string
  audit: OperationalArchiveAuditResult
  writtenFiles: MaterializedArchiveFileRecord[]
  catalogedFiles: AuditedArchiveFileEntry[]
}

// ==================== Pure TypeScript FIPS 180-4 SHA-256 ====================

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
])

function rotr32(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits))
}

/** Deterministic, zero-dependency FIPS 180-4 SHA-256 returning lowercase 64-char hex. */
export function computeSha256Hex(data: Uint8Array | string): string {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
  const len = bytes.length
  const totalBlocks = Math.ceil((len + 9) / 64)
  const padded = new Uint8Array(totalBlocks * 64)
  padded.set(bytes)
  padded[len] = 0x80

  const view = new DataView(padded.buffer)
  const bitLenHi = Math.floor(len / 0x20000000)
  const bitLenLo = (len << 3) >>> 0
  view.setUint32(padded.length - 8, bitLenHi, false)
  view.setUint32(padded.length - 4, bitLenLo, false)

  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19

  const w = new Uint32Array(64)

  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false)
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15]!
      const w2 = w[i - 2]!
      const s0 = rotr32(w15, 7) ^ rotr32(w15, 18) ^ (w15 >>> 3)
      const s1 = rotr32(w2, 17) ^ rotr32(w2, 19) ^ (w2 >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0
    }

    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25)
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0
      const S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) >>> 0

      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }

    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((v) => v.toString(16).padStart(8, '0'))
    .join('')
}

// ==================== Categorization Rules ====================

const CATEGORY_SET = new Set<string>(OPERATIONAL_ARCHIVE_CATEGORY_IDS)
const CODE_TO_CATEGORY = new Map<string, OperationalArchiveCategoryId>(
  OPERATIONAL_ARCHIVE_CATEGORIES.map((c) => [c.code, c.id])
)

const CLASSIFICATION_RULES: ReadonlyArray<{
  categoryId: OperationalArchiveCategoryId
  pattern: RegExp
}> = [
  {
    categoryId: '13_归档移交清册',
    pattern: /(归档|移交|清册|自检清单|manifest|handover|archive[_-]?index)/i
  },
  {
    categoryId: '10_预警报警与消警记录',
    pattern: /(预警|报警|消警|警情|超限处置|warning|alarm|alert)/i
  },
  {
    categoryId: '06_仪器检定与i角检校',
    pattern: /(检定|检校|校准|i角|i[_-]?angle|calibration|计量证书|仪器证书)/i
  },
  {
    categoryId: '05_初始值观测成果',
    pattern: /(初始值|初值|initial[_-]?value|首期初值)/i
  },
  {
    categoryId: '04_测点埋设与验收',
    pattern: /(埋设|测点验收|点位验收|布点图|点之记|点号映射|acceptance|point[_-]?install)/i
  },
  {
    categoryId: '03_基准网联测资料',
    pattern: /(基准网|控制网|联测|稳定性|起算点|基点复测|baseline|cpi|cpii|cp3|cpⅲ)/i
  },
  {
    categoryId: '02_实施方案与评审',
    pattern: /(实施方案|监测方案|方案|评审|审查意见|意见回复|技术交底|scheme|proposal|review)/i
  },
  {
    categoryId: '01_合同与任务书',
    pattern: /(合同|任务书|委托书|委托单|中标|招标|资质|contract|commission)/i
  },
  {
    categoryId: '08_平差与数据处理',
    pattern: /(平差|科傻|cosa|精度评定|单位权|数据处理|adjustment|\.(in1|in2|ou1|ou2|csg|adj)$)/i
  },
  {
    categoryId: '12_阶段总结与年报',
    pattern: /(总结|年报|年度报告|阶段报告|停测|完工|annual|summary)/i
  },
  {
    categoryId: '09_监测期报与快报',
    pattern: /(日报|周报|月报|期报|快报|简报|监测报告|成果表|趋势图|bulletin|express|report)/i
  },
  {
    categoryId: '11_现场巡视与影像',
    pattern: /(巡视|巡查|病害|裂缝|渗漏|现场照片|影像|inspection|photo|\.(jpg|jpeg|png|heic|webp|mp4|mov)$)/i
  },
  {
    categoryId: '07_外业原始观测手簿',
    pattern: /(原始|手簿|外业|观测记录|点云|激光扫描|fieldbook|raw|\.(gsi|dat|lev|sdr|fbk|fls|e57|las|laz|rcs)$)/i
  }
]

function resolveExplicitCategory(raw?: string): OperationalArchiveCategoryId | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (CATEGORY_SET.has(trimmed)) {
    return trimmed as OperationalArchiveCategoryId
  }
  const codeMatch = /^(\d{2})(?:[_-\s]|$)/.exec(trimmed)
  if (codeMatch) {
    return CODE_TO_CATEGORY.get(codeMatch[1]!) ?? null
  }
  return null
}

function resolvePathPrefixCategory(relativePath?: string): OperationalArchiveCategoryId | null {
  if (!relativePath) return null
  const normalized = relativePath.replaceAll('\\', '/').trim()
  for (const segment of normalized.split('/')) {
    const matched = resolveExplicitCategory(segment)
    if (matched) return matched
  }
  return null
}

export function classifyOperationalArchiveFile(
  file: Pick<OperationalArchiveFileInput, 'fileName' | 'relativePath' | 'categoryId' | 'fileType'>
): {
  categoryId: OperationalArchiveCategoryId | 'uncategorized'
  categorizedBy: 'explicit' | 'path-prefix' | 'rule' | 'uncategorized'
} {
  const explicit = resolveExplicitCategory(file.categoryId)
  if (explicit) {
    return { categoryId: explicit, categorizedBy: 'explicit' }
  }
  const byPrefix = resolvePathPrefixCategory(file.relativePath)
  if (byPrefix) {
    return { categoryId: byPrefix, categorizedBy: 'path-prefix' }
  }
  const cleanFileName = (file.fileName ?? '').trim()
  const probe = [file.relativePath ?? '', cleanFileName, file.fileType ?? '']
    .map((s) => s.trim())
    .filter(Boolean)
    .join(' ')
  for (const rule of CLASSIFICATION_RULES) {
    if (rule.pattern.test(cleanFileName) || rule.pattern.test(probe)) {
      return { categoryId: rule.categoryId, categorizedBy: 'rule' }
    }
  }
  return { categoryId: 'uncategorized', categorizedBy: 'uncategorized' }
}

function safeBasename(fileName: string): string {
  const parts = fileName.replaceAll('\\', '/').split('/').filter(Boolean)
  const last = parts[parts.length - 1] ?? 'unnamed-file'
  return last.replace(/^\.+$/, 'unnamed-file')
}

function round(value: number, decimals: number): number {
  const factor = 10 ** decimals
  return Math.round((value + Number.EPSILON) * factor) / factor
}

function buildSelfCheckMarkdown(params: {
  projectName: string
  auditedAtIso: string
  completenessPct: number
  mandatoryCompletenessPct: number
  readyForHandover: boolean
  categories: readonly ArchiveCategoryAuditStatus[]
  missingMandatoryCategories: readonly OperationalArchiveCategoryId[]
  missingOptionalCategories: readonly OperationalArchiveCategoryId[]
  uncategorizedFiles: readonly AuditedArchiveFileEntry[]
  totalFileCount: number
  hashedFileCount: number
}): string {
  const {
    projectName,
    auditedAtIso,
    completenessPct,
    mandatoryCompletenessPct,
    readyForHandover,
    categories,
    missingMandatoryCategories,
    missingOptionalCategories,
    uncategorizedFiles,
    totalFileCount,
    hashedFileCount
  } = params

  const checklistLines = categories.map((cat) => {
    const check = cat.fileCount > 0 ? 'x' : ' '
    const badge =
      cat.status === 'complete'
        ? `齐全（${cat.fileCount} 份，SHA-256 校验 ${cat.hashedFileCount} 份）`
        : cat.status === 'missing-mandatory'
          ? '缺失【必归档】'
          : '空缺（按阶段/事件条件归档）'
    return `- [${check}] **${cat.id}** — ${badge}`
  })

  const tableRows = categories.map((cat) => {
    const sampleNames =
      cat.files.length > 0
        ? cat.files
            .slice(0, 3)
            .map((f) => `\`${f.fileName}\``)
            .join('、') + (cat.files.length > 3 ? ` 等 ${cat.files.length} 份` : '')
        : '—'
    const statusText =
      cat.status === 'complete'
        ? '已归档'
        : cat.status === 'missing-mandatory'
          ? '缺失（必交）'
          : '可选待补'
    return `| ${cat.id} | ${cat.mandatory ? '必归档' : '条件归档'} | ${cat.fileCount} | ${cat.hashedFileCount} | ${statusText} | ${sampleNames} |`
  })

  return [
    `# ${projectName} — 运营期监测 13 类标准归档自检清单`,
    '',
    '> **【审阅声明】** AI 辅助归档自检草稿，正式移交业主/监理档案室前须经项目内业责任人及监测技术负责人复核签认。',
    '',
    '## 一、归档完整性总览',
    '',
    `- **项目名称**：${projectName}`,
    `- **自检时间**：${auditedAtIso}`,
    `- **13 类总覆盖率**：${completenessPct.toFixed(1)}%（${categories.filter((c) => c.fileCount > 0).length} / ${categories.length} 类）`,
    `- **必归档覆盖率**：${mandatoryCompletenessPct.toFixed(1)}%（${categories.filter((c) => c.mandatory && c.fileCount > 0).length} / ${categories.filter((c) => c.mandatory).length} 类）`,
    `- **纳入核验文件数**：${totalFileCount} 份（已生成 SHA-256 摘要 ${hashedFileCount} 份）`,
    `- **移交就绪判定**：**${readyForHandover ? '满足必归档移交条件' : `暂不满足移交条件（尚缺 ${missingMandatoryCategories.length} 个必归档大类）`}**`,
    '',
    '## 二、13 大类逐项打钩自检',
    '',
    ...checklistLines,
    '',
    '## 三、分类明细核查表',
    '',
    '| 归档大类目录 | 属性 | 文件数 | SHA-256数 | 状态 | 已入档代表文件 |',
    '| --- | --- | ---: | ---: | --- | --- |',
    ...tableRows,
    '',
    '## 四、缺项与整改提示',
    '',
    ...(missingMandatoryCategories.length > 0
      ? [
          '### 缺失必归档大类（须补齐后方可移交）',
          ...missingMandatoryCategories.map((id) => {
            const spec = OPERATIONAL_ARCHIVE_CATEGORIES.find((c) => c.id === id)
            return `- **${id}**：建议补交 ${spec?.expectedArtifactsZh ?? '对应正式归档材料'}`
          }),
          ''
        ]
      : ['- 所有必归档大类均已有文件入档。', '']),
    ...(missingOptionalCategories.length > 0
      ? [
          '### 条件归档大类提示',
          ...missingOptionalCategories.map(
            (id) => `- **${id}**：如本期无对应预警/年报节点，建议在目录内附“无预警/阶段未至说明”留痕。`
          ),
          ''
        ]
      : []),
    ...(uncategorizedFiles.length > 0
      ? [
          '### 待人工归类文件',
          ...uncategorizedFiles.map((f) => `- \`${f.relativePath || f.fileName}\`（请显式指定 13 类归档目录）`),
          ''
        ]
      : []),
    '## 五、归档签认栏',
    '',
    '- 内业资料整理：__________　日期：__________',
    '- 监测技术负责：__________　日期：__________',
    '- 档案接收签认：__________　日期：__________',
    ''
  ].join('\n')
}

export function auditOperationalArchive(
  projectName: string,
  files: readonly OperationalArchiveFileInput[],
  auditedAtIso = new Date().toISOString()
): OperationalArchiveAuditResult {
  const cleanProjectName = projectName?.trim() || '城市轨道交通运营期监测项目'
  const byCategory = new Map<OperationalArchiveCategoryId, AuditedArchiveFileEntry[]>(
    OPERATIONAL_ARCHIVE_CATEGORY_IDS.map((id) => [id, []])
  )
  const auditedFiles: AuditedArchiveFileEntry[] = []
  const uncategorizedFiles: AuditedArchiveFileEntry[] = []

  for (const file of files ?? []) {
    const fileName = safeBasename(file.fileName || file.relativePath || 'unnamed-file')
    const classification = classifyOperationalArchiveFile({
      fileName,
      relativePath: file.relativePath,
      categoryId: file.categoryId,
      fileType: file.fileType
    })

    let sha256 = file.sha256?.trim().toLowerCase() || undefined
    let sizeBytes =
      file.sizeBytes !== undefined && Number.isFinite(file.sizeBytes) && file.sizeBytes >= 0
        ? Math.floor(file.sizeBytes)
        : undefined
    const hasContent = file.bytes !== undefined || file.text !== undefined

    if (file.bytes !== undefined) {
      sha256 = computeSha256Hex(file.bytes)
      sizeBytes = file.bytes.byteLength
    } else if (file.text !== undefined) {
      const encoded = new TextEncoder().encode(file.text)
      sha256 = computeSha256Hex(encoded)
      sizeBytes = encoded.byteLength
    }

    const relativePath =
      file.relativePath?.trim() ||
      (classification.categoryId !== 'uncategorized'
        ? `${classification.categoryId}/${fileName}`
        : fileName)

    const entry: AuditedArchiveFileEntry = {
      fileName,
      relativePath,
      categoryId: classification.categoryId,
      categorizedBy: classification.categorizedBy,
      ...(sha256 ? { sha256 } : {}),
      ...(sizeBytes !== undefined ? { sizeBytes } : {}),
      hasContent
    }

    auditedFiles.push(entry)
    if (classification.categoryId === 'uncategorized') {
      uncategorizedFiles.push(entry)
    } else {
      byCategory.get(classification.categoryId)!.push(entry)
    }
  }

  const categories: ArchiveCategoryAuditStatus[] = OPERATIONAL_ARCHIVE_CATEGORIES.map((spec) => {
    const catFiles = byCategory.get(spec.id) ?? []
    const hashedCount = catFiles.filter((f) => Boolean(f.sha256)).length
    const status: ArchiveCategoryAuditStatus['status'] =
      catFiles.length > 0
        ? 'complete'
        : spec.mandatory
          ? 'missing-mandatory'
          : 'optional-empty'
    return {
      id: spec.id,
      code: spec.code,
      titleZh: spec.titleZh,
      mandatory: spec.mandatory,
      fileCount: catFiles.length,
      hashedFileCount: hashedCount,
      status,
      files: catFiles
    }
  })

  const mandatoryCats = categories.filter((c) => c.mandatory)
  const coveredCategoryCount = categories.filter((c) => c.fileCount > 0).length
  const coveredMandatoryCount = mandatoryCats.filter((c) => c.fileCount > 0).length
  const completenessPct = round((coveredCategoryCount / categories.length) * 100, 1)
  const mandatoryCompletenessPct = round((coveredMandatoryCount / mandatoryCats.length) * 100, 1)
  const missingMandatoryCategories = categories
    .filter((c) => c.status === 'missing-mandatory')
    .map((c) => c.id)
  const missingOptionalCategories = categories
    .filter((c) => c.status === 'optional-empty')
    .map((c) => c.id)
  const readyForHandover = missingMandatoryCategories.length === 0
  const hashedFileCount = auditedFiles.filter((f) => Boolean(f.sha256)).length

  const selfCheckMarkdown = buildSelfCheckMarkdown({
    projectName: cleanProjectName,
    auditedAtIso,
    completenessPct,
    mandatoryCompletenessPct,
    readyForHandover,
    categories,
    missingMandatoryCategories,
    missingOptionalCategories,
    uncategorizedFiles,
    totalFileCount: auditedFiles.length,
    hashedFileCount
  })

  return {
    projectName: cleanProjectName,
    auditedAtIso,
    totalCategoryCount: categories.length,
    mandatoryCategoryCount: mandatoryCats.length,
    coveredCategoryCount,
    coveredMandatoryCount,
    completenessPct,
    mandatoryCompletenessPct,
    readyForHandover,
    totalFileCount: auditedFiles.length,
    hashedFileCount,
    missingMandatoryCategories,
    missingOptionalCategories,
    categories,
    files: auditedFiles,
    uncategorizedFiles,
    selfCheckMarkdown
  }
}

// ==================== Node Disk Materialization ====================

type NodeFsPromisesLike = {
  mkdir: (path: string, options?: { recursive?: boolean }) => Promise<unknown>
  writeFile: (path: string, data: string | Uint8Array, encoding?: 'utf8') => Promise<void>
}

type NodePathLike = {
  join: (...paths: string[]) => string
}

async function loadNodeFsAndPath(): Promise<{ fs: NodeFsPromisesLike; path: NodePathLike }> {
  const fsSpecifier = 'node:fs/promises'
  const pathSpecifier = 'node:path'
  const [fsMod, pathMod] = await Promise.all([
    import(/* @vite-ignore */ fsSpecifier) as Promise<NodeFsPromisesLike>,
    import(/* @vite-ignore */ pathSpecifier) as Promise<NodePathLike>
  ])
  return { fs: fsMod, path: pathMod }
}

/**
 * Creates all 13 standard operational monitoring archive subdirectories on disk,
 * writes any input files carrying bytes/text into their categorized subdirectories,
 * and writes `13_归档移交清册/归档清单.json` + `13_归档移交清册/归档自检清单.md`.
 */
export async function materializeOperationalArchiveTree(
  targetRootDir: string,
  projectName: string,
  files: readonly OperationalArchiveFileInput[]
): Promise<MaterializedOperationalArchiveResult> {
  if (!targetRootDir || !targetRootDir.trim()) {
    throw new Error('归档落盘目标目录 targetRootDir 不能为空')
  }
  const { fs, path } = await loadNodeFsAndPath()
  const createdAtIso = new Date().toISOString()

  await fs.mkdir(targetRootDir, { recursive: true })
  const createdDirectories: string[] = []
  for (const catId of OPERATIONAL_ARCHIVE_CATEGORY_IDS) {
    const dirPath = path.join(targetRootDir, catId)
    await fs.mkdir(dirPath, { recursive: true })
    createdDirectories.push(dirPath)
  }

  const writtenFiles: MaterializedArchiveFileRecord[] = []

  // Write provided files that include in-memory content (bytes or text) into their target categories
  const effectiveInputs: OperationalArchiveFileInput[] = [...(files ?? [])]
  for (const inputFile of files ?? []) {
    if (inputFile.bytes === undefined && inputFile.text === undefined) continue
    const fileName = safeBasename(inputFile.fileName || inputFile.relativePath || 'unnamed-file')
    const classification = classifyOperationalArchiveFile({
      fileName,
      relativePath: inputFile.relativePath,
      categoryId: inputFile.categoryId,
      fileType: inputFile.fileType
    })
    if (classification.categoryId === 'uncategorized') continue

    const targetPath = path.join(targetRootDir, classification.categoryId, fileName)
    const rawBytes =
      inputFile.bytes !== undefined
        ? inputFile.bytes
        : new TextEncoder().encode(inputFile.text ?? '')
    await fs.writeFile(targetPath, rawBytes)
    writtenFiles.push({
      categoryId: classification.categoryId,
      fileName,
      relativePath: `${classification.categoryId}/${fileName}`,
      absolutePath: targetPath,
      sha256: computeSha256Hex(rawBytes),
      sizeBytes: rawBytes.byteLength,
      generated: false
    })
  }

  // Include the generated handover files in the final audit so category 13 reflects generated artifacts accurately
  const preAudit = auditOperationalArchive(projectName, effectiveInputs, createdAtIso)
  const selfCheckFileName = '归档自检清单.md'
  const manifestFileName = '归档清单.json'

  const handoverDir = path.join(targetRootDir, '13_归档移交清册')
  const selfCheckPath = path.join(handoverDir, selfCheckFileName)
  const manifestPath = path.join(handoverDir, manifestFileName)

  // Compute final audit including generated checklist and manifest metadata
  const selfCheckBytes = new TextEncoder().encode(preAudit.selfCheckMarkdown)
  const selfCheckSha256 = computeSha256Hex(selfCheckBytes)

  const auditWithSelfCheck = auditOperationalArchive(
    projectName,
    [
      ...effectiveInputs,
      {
        fileName: selfCheckFileName,
        categoryId: '13_归档移交清册',
        text: preAudit.selfCheckMarkdown
      },
      {
        fileName: manifestFileName,
        categoryId: '13_归档移交清册',
        fileType: 'application/json'
      }
    ],
    createdAtIso
  )

  // Write the final self-check markdown (reflecting category 13 populated)
  const finalSelfCheckBytes = new TextEncoder().encode(auditWithSelfCheck.selfCheckMarkdown)
  const finalSelfCheckSha256 = computeSha256Hex(finalSelfCheckBytes)
  await fs.writeFile(selfCheckPath, auditWithSelfCheck.selfCheckMarkdown, 'utf8')
  writtenFiles.push({
    categoryId: '13_归档移交清册',
    fileName: selfCheckFileName,
    relativePath: `13_归档移交清册/${selfCheckFileName}`,
    absolutePath: selfCheckPath,
    sha256: finalSelfCheckSha256,
    sizeBytes: finalSelfCheckBytes.byteLength,
    generated: true
  })

  const manifestPayload = {
    schemaVersion: 1 as const,
    projectName: auditWithSelfCheck.projectName,
    createdAtIso,
    categories: OPERATIONAL_ARCHIVE_CATEGORY_IDS,
    summary: {
      totalCategoryCount: auditWithSelfCheck.totalCategoryCount,
      coveredCategoryCount: auditWithSelfCheck.coveredCategoryCount,
      completenessPct: auditWithSelfCheck.completenessPct,
      mandatoryCompletenessPct: auditWithSelfCheck.mandatoryCompletenessPct,
      readyForHandover: auditWithSelfCheck.readyForHandover,
      missingMandatoryCategories: auditWithSelfCheck.missingMandatoryCategories
    },
    writtenFiles: writtenFiles.map((f) => ({
      categoryId: f.categoryId,
      fileName: f.fileName,
      relativePath: f.relativePath,
      sha256: f.sha256,
      sizeBytes: f.sizeBytes,
      generated: f.generated
    })),
    catalogedFiles: auditWithSelfCheck.files
  }

  const manifestJson = JSON.stringify(manifestPayload, null, 2)
  const manifestBytes = new TextEncoder().encode(manifestJson)
  const manifestSha256 = computeSha256Hex(manifestBytes)
  await fs.writeFile(manifestPath, manifestJson, 'utf8')
  writtenFiles.push({
    categoryId: '13_归档移交清册',
    fileName: manifestFileName,
    relativePath: `13_归档移交清册/${manifestFileName}`,
    absolutePath: manifestPath,
    sha256: manifestSha256,
    sizeBytes: manifestBytes.byteLength,
    generated: true
  })

  // Suppress unused variable notice for initial checksum
  void selfCheckSha256

  return {
    schemaVersion: 1,
    projectName: auditWithSelfCheck.projectName,
    targetRootDir,
    createdAtIso,
    createdDirectories,
    manifestPath,
    manifestSha256,
    selfCheckPath,
    selfCheckSha256: finalSelfCheckSha256,
    audit: auditWithSelfCheck,
    writtenFiles,
    catalogedFiles: auditWithSelfCheck.files
  }
}
