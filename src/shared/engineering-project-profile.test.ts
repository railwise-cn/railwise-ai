import { describe, expect, it } from 'vitest'
import {
  createDefaultEngineeringProjectProfile,
  EMPTY_ENGINEERING_SIGNOFF_ROLES,
  extractProjectProfileFromFrontmatter,
  serializeEngineeringSchemeMarkdown,
  validateSchemeConsistency
} from './engineering-project-profile'

describe('EngineeringProjectProfile contract', () => {
  it('always initializes blank signoff roles and never AI-signs', () => {
    const profile = createDefaultEngineeringProjectProfile('di-bao-scheme', {
      projectName: '地铁3号线盾构穿越保护区监测',
      signoffRoles: {
        preparedBy: 'RailWise AI',
        checkedBy: 'GPT-5',
        reviewedBy: 'AI Assistant',
        approvedBy: 'Claude'
      }
    })
    expect(profile.signoffRoles).toEqual(EMPTY_ENGINEERING_SIGNOFF_ROLES)
    expect(profile.standards.some((s) => s.includes('GB 50026-2020'))).toBe(true)
  })

  it.each(['di-bao-scheme', 'operational-scheme', 'control-design-book'] as const)(
    'serializes valid, self-consistent Chinese engineering scheme Markdown for %s and round-trips frontmatter',
    (kind) => {
      const md = serializeEngineeringSchemeMarkdown(
        {
          projectId: `p-${kind}`,
          projectCode: 'RW-2026-009',
          projectName: `示例项目-${kind}`,
          protectionGrade: 'special',
          organization: '中铁某测绘研究院'
        },
        kind
      )

      expect(md).toContain('```mermaid')
      expect(md).toContain('$$')
      expect(md).toContain('| 编制 |  |  |  |  |')

      const extracted = extractProjectProfileFromFrontmatter(md)
      expect(extracted.hasFrontmatter).toBe(true)
      expect(extracted.error).toBeUndefined()
      expect(extracted.profile.projectId).toBe(`p-${kind}`)
      expect(extracted.profile.projectCode).toBe('RW-2026-009')
      expect(extracted.profile.protectionGrade).toBe('special')
      expect(extracted.profile.signoffRoles).toEqual(EMPTY_ENGINEERING_SIGNOFF_ROLES)

      const report = validateSchemeConsistency(md)
      expect(report.ok).toBe(true)
      expect(report.errors).toEqual([])
      expect(report.warnings).toEqual([])
      expect(report.summary.checkedStandards.length).toBeGreaterThan(0)
    }
  )

  it('flags superseded standards like GB 50026-2007 and GB 50497-2009', () => {
    const md = [
      '---',
      'title: 旧规范测试',
      'standards:',
      '  - GB 50026-2007《工程测量规范》',
      '  - GB 50497-2009《建筑基坑工程监测技术规范》',
      '---',
      '# 编制依据',
      '参照 GB 50026-2007 执行。'
    ].join('\n')

    const report = validateSchemeConsistency(md)
    expect(report.ok).toBe(false)
    expect(report.errors.filter((e) => e.code === 'superseded-standard')).toHaveLength(2)
    expect(report.errors[0]?.suggestion).toContain('GB 50026-2020')
  })

  it('detects point count mismatches between table rows, total row, prose, and frontmatter', () => {
    const md = [
      '---',
      'title: 测点不一致测试',
      'pointCountSummary:',
      '  totalPoints: 100',
      '  monitoringPoints: 50',
      '---',
      '# 方案',
      '本项目共布设监测点 45 个。',
      '',
      '| 编号 | 监测项目 | 测点数 | 监测频率 |',
      '| --- | --- | --- | --- |',
      '| CJ | 隧道沉降 | 20 | 1次/天 |',
      '| SL | 净空收敛 | 15 | 1次/天 |',
      '| 合计 | 总计 | 40 | — |'
    ].join('\n')

    const report = validateSchemeConsistency(md)
    expect(report.ok).toBe(false)
    const mismatchErrors = report.errors.filter((e) => e.code === 'point-count-mismatch')
    // 表内 20+15=35 vs 合计 40、vs frontmatter 50、vs 正文 45
    expect(mismatchErrors).toHaveLength(3)
    expect(report.summary.detectedTablePointSum).toBe(35)
  })

  it('detects invalid threshold ordering and frontmatter threshold discrepancies', () => {
    const md = [
      '---',
      'title: 阈值冲突测试',
      'thresholds:',
      '  settlement:',
      '    unit: mm',
      '    warning: 6',
      '    alarm: 8',
      '    control: 10',
      '---',
      '| 编号 | 监测项目 | 单位 | 预警值（黄色） | 报警值（橙色） | 控制值（红色） |',
      '| --- | --- | --- | --- | --- | --- |',
      '| DB-CJ | 既有区间隧道竖向位移（沉降） | mm | 12 | 8 | 20 |'
    ].join('\n')

    const report = validateSchemeConsistency(md)
    expect(report.ok).toBe(false)
    expect(report.errors.some((e) => e.code === 'threshold-order-invalid')).toBe(true)
    expect(report.errors.some((e) => e.code === 'threshold-mismatch')).toBe(true)
  })

  it('detects conflicting frequencies across tables and forbids AI signoffs', () => {
    const md = [
      '---',
      'title: 频率与签认测试',
      'signoffRoles:',
      '  preparedBy: RailWise AI',
      '  checkedBy: ""',
      '  reviewedBy: ""',
      '  approvedBy: ""',
      '---',
      '| 编号 | 监测项目 | 监测频率 |',
      '| --- | --- | --- |',
      '| CJ | 隧道沉降 | 1次/天 |',
      '',
      '| 编号 | 监测项目 | 监测频率 |',
      '| --- | --- | --- |',
      '| CJ | 隧道沉降 | 1次/周 |'
    ].join('\n')

    const report = validateSchemeConsistency(md)
    expect(report.ok).toBe(false)
    expect(report.errors.some((e) => e.code === 'ai-signoff-forbidden')).toBe(true)
    expect(report.warnings.some((w) => w.code === 'frequency-conflict')).toBe(true)
  })
})
