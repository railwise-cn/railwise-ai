#!/usr/bin/env node
/**
 * Release-blocking 6-Dimension 84-Probe AI Engineering Eval Gate runner.
 * Runs the deterministic offline eval suite inside `kun` via Vitest and exits
 * non-zero if any dimension falls below its mandatory threshold.
 */
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, '..')
const kunDir = resolve(repoRoot, 'kun')

const result = spawnSync(
  process.platform === 'win32' ? 'npm.cmd' : 'npm',
  ['test', '--', '--run', 'src/evals/ai-eval-gate.test.ts'],
  {
    cwd: kunDir,
    stdio: 'inherit',
    env: process.env
  }
)

if (result.error) {
  console.error('[ai-eval-gate] Failed to launch eval suite:', result.error.message)
  process.exit(1)
}
process.exit(result.status ?? 1)
