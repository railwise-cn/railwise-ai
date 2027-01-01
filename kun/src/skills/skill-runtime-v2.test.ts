import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { SkillRuntime } from './skill-runtime.js'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('SkillRuntime V2 declarative YAML frontmatter & budgets', () => {
  it('parses Skill V2 budget, knowledge policy, requiredTools, disclaimer, and enforces per-skill byte caps', async () => {
    const root = mkdtempSync(join(tmpdir(), 'railwise-skill-v2-'))
    tempDirs.push(root)

    const criticalDir = join(root, 'critical-geotech')
    mkdirSync(criticalDir, { recursive: true })
    writeFileSync(
      join(criticalDir, 'SKILL.md'),
      `---
schemaVersion: 2
id: critical-geotech
name: 关键岩土复核
version: 2.0.0
description: 高优先级岩土规范复核技能
budget:
  priorityTier: critical
  maxInstructionBytes: 1200
knowledge:
  domains: [geotechnical, foundation-pit]
  preferLocalFirst: true
  authorityPriority: [district, municipal, provincial, national, internal]
requiredTools: [kb_search, kb_resolve_authority]
disclaimer: AI 辅助复核，不替代注册岩土工程师签认。
---

# 关键岩土复核

${'软土深基坑测斜与坑底抗隆起稳定验算说明。'.repeat(80)}
`,
      'utf8'
    )

    const optionalDir = join(root, 'optional-notes')
    mkdirSync(optionalDir, { recursive: true })
    writeFileSync(
      join(optionalDir, 'SKILL.md'),
      `---
schemaVersion: 2
id: optional-notes
name: 可选补充说明
budget:
  priorityTier: optional
  maxInstructionBytes: 900
---

# 可选补充说明

简单补充文本。
`,
      'utf8'
    )

    const runtime = await SkillRuntime.create(
      { enabled: true, roots: [root], legacySkillMd: true },
      { instructionBudgetBytes: 4000 }
    )

    const res = runtime.resolveTurn({
      prompt: '请同时启用 /skill:optional-notes 和 /skill:critical-geotech 做软土深基坑复核',
      workspace: root
    })

    expect(res.activeSkillIds).toContain('critical-geotech')
    expect(res.activeSkillIds).toContain('optional-notes')
    const criticalReport = res.budgetReport?.find((entry) => entry.skillId === 'critical-geotech')
    expect(criticalReport).toBeDefined()
    expect(criticalReport?.schemaVersion).toBe(2)
    expect(criticalReport?.priorityTier).toBe('critical')
    expect(criticalReport?.maxInstructionBytes).toBe(1200)
    expect(criticalReport?.allocatedBytes).toBeLessThanOrEqual(1200)
    expect(criticalReport?.truncated).toBe(true)

    const criticalInstruction = res.instructions.find((text) => text.includes('critical-geotech')) ?? ''
    expect(criticalInstruction).toContain('Skill Knowledge Policy (V2)')
    expect(criticalInstruction).toContain('district > municipal > provincial > national > internal')
    expect(criticalInstruction).toContain('Mandatory Disclaimer: AI 辅助复核，不替代注册岩土工程师签认。')
    expect(criticalInstruction).toContain('Recommended tools: kb_search, kb_resolve_authority')
  })

  it('loads the real bundled geotech-deformation-diagnosis Skill V2 package cleanly', async () => {
    const optionalSkillsRoot = resolve(fileURLToPath(new URL('../../../src/asset/optional-skills', import.meta.url)))
    const runtime = await SkillRuntime.create({
      enabled: true,
      roots: [optionalSkillsRoot],
      legacySkillMd: true
    })

    const res = runtime.resolveTurn({
      prompt: '请分析杭州软土深基坑围护测斜突增的岩土变形机理，并对照 DB33 规范',
      workspace: optionalSkillsRoot,
      selectedSkillIds: ['geotech-deformation-diagnosis']
    })

    expect(res.activeSkillIds).toEqual(['geotech-deformation-diagnosis'])
    expect(res.budgetReport?.[0]).toMatchObject({
      skillId: 'geotech-deformation-diagnosis',
      schemaVersion: 2,
      priorityTier: 'standard',
      truncated: false
    })
    expect(res.instructions[0]).toContain('Skill Knowledge Policy (V2)')
    expect(res.instructions[0]).toContain('不替代注册岩土工程师')
  })
})
