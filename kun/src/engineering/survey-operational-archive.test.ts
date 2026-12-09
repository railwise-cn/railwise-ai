import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  auditOperationalArchive,
  computeSha256Hex,
  materializeOperationalArchiveTree,
  OPERATIONAL_ARCHIVE_CATEGORY_IDS,
  type OperationalArchiveFileInput
} from './survey-operational-archive.js'

function nodeSha256(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex')
}

describe('survey-operational-archive (Operational Monitoring 13-Category Standard Archive Builder)', () => {
  it('computes FIPS 180-4 SHA-256 bit-for-bit identical to node:crypto across UTF-8, multi-block, and binary inputs', () => {
    const samples: Array<string | Uint8Array> = [
      '',
      'abc',
      '城市轨道交通运营期结构长期变形监测 13 类标准归档校验测试',
      'A'.repeat(257),
      new Uint8Array(Array.from({ length: 199 }, (_, i) => (i * 37 + 13) & 0xff))
    ]
    for (const sample of samples) {
      expect(computeSha256Hex(sample)).toBe(nodeSha256(sample))
    }
  })

  it('categorizes files by explicit category, path prefix, and smart filename rules, and detects missing mandatory categories', () => {
    const files: OperationalArchiveFileInput[] = [
      { fileName: '运营监测委托合同.pdf', text: 'contract-bytes' },
      { fileName: '地铁3号线监测实施方案与专家评审回复.docx', text: 'scheme-bytes' },
      { fileName: '高程基准网第1期联测稳定性报告.pdf', text: 'baseline-bytes' },
      { fileName: '水准仪DINI03检定证书与i角检校表.pdf', text: 'i-angle-bytes' },
      { fileName: '2026-06-05_L3_上行.gsi', bytes: new Uint8Array([1, 2, 3, 4, 5]) },
      { fileName: 'cosa_level.in1', text: 'IN1 DATA' },
      { fileName: '第12期监测期报.pdf', text: 'period-report' },
      { fileName: '2026-06-05_隧道裂缝巡视.jpg', bytes: new Uint8Array([0xff, 0xd8, 0xff]) },
      { fileName: 'custom-note.txt', categoryId: '04', text: 'explicit-code-04' },
      { fileName: 'readme-misc.bin', text: 'misc-unknown' }
    ]

    const audit = auditOperationalArchive('地铁 3 号线运营期结构长期监测', files, '2026-06-05T10:00:00Z')

    expect(audit.totalCategoryCount).toBe(13)
    expect(audit.coveredCategoryCount).toBe(9)
    expect(audit.completenessPct).toBeCloseTo((9 / 13) * 100, 1)
    expect(audit.readyForHandover).toBe(false)

    // Missing mandatory categories should include 05_初始值观测成果 and 13_归档移交清册
    expect(audit.missingMandatoryCategories).toEqual([
      '05_初始值观测成果',
      '13_归档移交清册'
    ])
    // Optional conditional categories 10 & 12 are flagged as optional-empty, not missingMandatory
    expect(audit.missingOptionalCategories).toEqual([
      '10_预警报警与消警记录',
      '12_阶段总结与年报'
    ])

    // Verify specific categorizations & SHA-256 digests
    const gsiEntry = audit.files.find((f) => f.fileName === '2026-06-05_L3_上行.gsi')!
    expect(gsiEntry.categoryId).toBe('07_外业原始观测手簿')
    expect(gsiEntry.sha256).toBe(nodeSha256(new Uint8Array([1, 2, 3, 4, 5])))
    expect(gsiEntry.sizeBytes).toBe(5)

    const cosaEntry = audit.files.find((f) => f.fileName === 'cosa_level.in1')!
    expect(cosaEntry.categoryId).toBe('08_平差与数据处理')

    const explicitEntry = audit.files.find((f) => f.fileName === 'custom-note.txt')!
    expect(explicitEntry.categoryId).toBe('04_测点埋设与验收')
    expect(explicitEntry.categorizedBy).toBe('explicit')

    expect(audit.uncategorizedFiles.map((f) => f.fileName)).toEqual(['readme-misc.bin'])

    // Verify selfCheckMarkdown contains key headers, checkboxes, and missing category warnings
    expect(audit.selfCheckMarkdown).toContain('地铁 3 号线运营期结构长期监测')
    expect(audit.selfCheckMarkdown).toContain('- [x] **01_合同与任务书**')
    expect(audit.selfCheckMarkdown).toContain('- [ ] **05_初始值观测成果**')
    expect(audit.selfCheckMarkdown).toContain('缺失必归档大类')
    expect(audit.selfCheckMarkdown).toContain('readme-misc.bin')
  })

  it('materializes all 13 archive directories on disk with valid 归档清单.json, 归档自检清单.md, and verified SHA-256 hashes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'railwise-op-archive-'))
    try {
      const files: OperationalArchiveFileInput[] = [
        { fileName: '01_委托合同.pdf', text: '合同正文内容' },
        { fileName: '监测实施方案与专家评审意见回复.md', text: '# 实施方案' },
        { fileName: '基准网联测与稳定性分析报告.md', text: '# 基准网' },
        { fileName: '测点埋设与现场验收签认表.md', text: '# 测点验收' },
        { fileName: '初始值3次独立观测审批表.md', text: '# 初始值' },
        { fileName: '水准仪检定证书与i角检验记录.md', text: '# i角<=15"' },
        { fileName: 'line3_epoch12.gsi', text: '110001+00000BM01 32..00+00015230' },
        { fileName: 'cosa_net.in2', text: 'BM01 BM02 0.12345 0.50' },
        { fileName: '第12期运营期监测期报.md', text: '# 第12期期报' },
        { fileName: '第12期预警报警与消警记录.md', text: '# 无预警声明' },
        { fileName: '区间结构巡视记录_20260605.jpg', bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]) },
        { fileName: '2026年度运营期监测总结年报.md', text: '# 年度总结' }
      ]

      const res = await materializeOperationalArchiveTree(
        root,
        '地铁 3 号线全线运营期监测项目',
        files
      )

      // All 13 standard subdirectories exist on disk
      const diskDirs = (await readdir(root)).sort()
      expect(diskDirs).toEqual([...OPERATIONAL_ARCHIVE_CATEGORY_IDS].sort())
      expect(res.createdDirectories).toHaveLength(13)

      // All 13 categories covered (12 supplied + category 13 generated files) => 100% ready for handover!
      expect(res.audit.completenessPct).toBe(100)
      expect(res.audit.mandatoryCompletenessPct).toBe(100)
      expect(res.audit.readyForHandover).toBe(true)
      expect(res.audit.missingMandatoryCategories).toEqual([])

      // Verify manifest JSON & self-check markdown exist and match SHA-256 digests on disk
      const manifestRaw = await readFile(res.manifestPath, 'utf8')
      expect(nodeSha256(manifestRaw)).toBe(res.manifestSha256)
      const manifestParsed = JSON.parse(manifestRaw) as {
        schemaVersion: number
        projectName: string
        categories: string[]
        summary: { completenessPct: number; readyForHandover: boolean }
        writtenFiles: Array<{ relativePath: string; sha256: string; sizeBytes: number }>
      }
      expect(manifestParsed.schemaVersion).toBe(1)
      expect(manifestParsed.categories).toEqual([...OPERATIONAL_ARCHIVE_CATEGORY_IDS])
      expect(manifestParsed.summary.completenessPct).toBe(100)
      expect(manifestParsed.summary.readyForHandover).toBe(true)

      const selfCheckRaw = await readFile(res.selfCheckPath, 'utf8')
      expect(nodeSha256(selfCheckRaw)).toBe(res.selfCheckSha256)
      expect(selfCheckRaw).toContain('满足必归档移交条件')

      // Verify every single written file on disk matches its recorded SHA-256 digest!
      for (const wf of res.writtenFiles) {
        const diskBuf = await readFile(wf.absolutePath)
        expect(diskBuf.byteLength).toBe(wf.sizeBytes)
        expect(nodeSha256(diskBuf)).toBe(wf.sha256)
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
