#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseCliArgs, REPO_ROOT, resolvePackagedExecutable } from './railwise-cua-driver.mjs'
import * as scenario01 from './scenarios/01-scheme-design.mjs'
import * as scenario02 from './scenarios/02-scheme-drafting.mjs'
import * as scenario03 from './scenarios/03-field-guidance.mjs'
import * as scenario04 from './scenarios/04-v071-regression-qa.mjs'
import * as scenario05 from './scenarios/05-v072-knowledge-citations.mjs'
import * as scenario06 from './scenarios/06-v072-write-migration-adversarial.mjs'
import * as scenario07 from './scenarios/07-v072-connector-lifecycle-and-workspaces.mjs'
import * as scenario08 from './scenarios/08-v072-stress-en-dark-narrow-offline.mjs'
import * as scenario09 from './scenarios/09-v072-real-toolcall-and-knowledge-hub.mjs'
import * as scenario10 from './scenarios/10-v072-comprehensive-edge-cases.mjs'
import * as scenario11 from './scenarios/11-v072-hardening-stress-and-offline.mjs'

const ALL_SCENARIOS = [
  scenario01,
  scenario02,
  scenario03,
  scenario04,
  scenario05,
  scenario06,
  scenario07,
  scenario08,
  scenario09,
  scenario10,
  scenario11
]

function readGitHead() {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim()
  } catch {
    return 'unknown'
  }
}

function buildMarkdownSummary(report) {
  const lines = [
    '# RailWise AI Surveying CUA Verification Report',
    '',
    `- **Generated**: ${report.generatedAt}`,
    `- **Git HEAD**: \`${report.gitHead}\``,
    `- **Packaged Binary**: \`${report.executable}\``,
    `- **Overall Status**: ${report.status === 'passed' ? 'PASS' : 'FAIL'} (${report.passedCount}/${report.totalCount} scenarios)`,
    `- **Total Duration**: ${(report.durationMs / 1000).toFixed(1)}s`,
    '',
    '## Scenario Summary',
    '',
    '| Scenario | Title | Status | Checks | AX Views Audited | Unnamed AX | Native `<select>` | Duration |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |'
  ]

  for (const item of report.scenarios) {
    const audits = item.audits ?? []
    const unnamed = audits.reduce((sum, a) => sum + (a.unnamedInteractiveAxCount ?? 0), 0)
    const nativeSelects = audits.reduce((sum, a) => sum + (a.nativeSelectCount ?? 0), 0)
    const passedChecks = (item.checks ?? []).filter((c) => c.passed).length
    const totalChecks = (item.checks ?? []).length
    lines.push(
      `| \`${item.id}\` | ${item.title} | ${item.status.toUpperCase()} | ${passedChecks}/${totalChecks} | ${audits.length} | ${unnamed} | ${nativeSelects} | ${(item.durationMs / 1000).toFixed(1)}s |`
    )
  }

  for (const item of report.scenarios) {
    lines.push('', `### ${item.id} — ${item.title}`, '')
    if (item.error) {
      lines.push(`> **Error**: ${item.error}`, '')
    }
    if (item.checks?.length) {
      lines.push('| Check | Result | Detail |', '| --- | --- | --- |')
      for (const check of item.checks) {
        const detail = String(check.detail ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')
        lines.push(`| \`${check.name}\` | ${check.passed ? 'PASS' : 'FAIL'} | ${detail} |`)
      }
      lines.push('')
    }
    if (item.audits?.length) {
      lines.push('#### AX & DOM Audits', '', '| View | Interactive AX | Unnamed AX | Native `<select>` | Empty DOM Buttons | Raw `refresh` |', '| --- | --- | --- | --- | --- | --- |')
      for (const audit of item.audits) {
        lines.push(
          `| \`${audit.viewName}\` | ${audit.interactiveAxCount} | ${audit.unnamedInteractiveAxCount} | ${audit.nativeSelectCount} | ${audit.emptyDomButtonCount} | ${audit.rawRefreshButtons?.length ?? 0} |`
        )
      }
      lines.push('')
    }
  }

  return `${lines.join('\n')}\n`
}

async function main() {
  const args = parseCliArgs()
  const executable = resolvePackagedExecutable(args.appPath)
  const selected = args.only
    ? ALL_SCENARIOS.filter((mod) => mod.SCENARIO_ID.includes(args.only))
    : ALL_SCENARIOS

  if (selected.length === 0) {
    throw new Error(`No CUA scenarios matched --only=${args.only}`)
  }

  await mkdir(args.outputDir, { recursive: true })
  const suiteStartedAt = Date.now()
  const results = []

  for (const mod of selected) {
    const start = Date.now()
    console.log(`[cua] Running ${mod.SCENARIO_ID}: ${mod.SCENARIO_TITLE}`)
    try {
      const result = await mod.runScenario({
        appPath: executable,
        outputDir: args.outputDir,
        screenshots: args.screenshots,
        keepTemp: args.keepTemp
      })
      results.push(result)
      console.log(`[cua] PASS ${mod.SCENARIO_ID} (${result.checks.length} checks, ${result.durationMs}ms)`)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      results.push({
        id: mod.SCENARIO_ID,
        title: mod.SCENARIO_TITLE,
        status: 'failed',
        durationMs: Date.now() - start,
        error: message,
        checks: [],
        audits: [],
        screenshots: []
      })
      console.error(`[cua] FAIL ${mod.SCENARIO_ID}: ${message}`)
    }
  }

  const passedCount = results.filter((item) => item.status === 'passed').length
  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    gitHead: readGitHead(),
    executable,
    status: passedCount === results.length ? 'passed' : 'failed',
    passedCount,
    totalCount: results.length,
    durationMs: Date.now() - suiteStartedAt,
    scenarios: results
  }

  const jsonPath = join(args.outputDir, 'railwise-cua-report.json')
  const mdPath = join(args.outputDir, 'railwise-cua-report.md')
  await writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  await writeFile(mdPath, buildMarkdownSummary(report), 'utf8')

  console.log(`[cua] Report written to:\n  - ${jsonPath}\n  - ${mdPath}`)
  if (report.status !== 'passed') {
    process.exitCode = 1
  }
}

main().catch((error) => {
  console.error(`[cua] Fatal error: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
