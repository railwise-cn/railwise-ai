import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { parse } from 'yaml'
import { validateWindowsSmokeSource } from './prepare-windows-install-smoke.mjs'
import { windowsSmokeProvenance } from './verify-windows-install-smoke.mjs'

function source() {
  return {
    repository: 'railwise-cn/railwise-ai', runId: '1234', runAttempt: 1,
    workflow: '.github/workflows/release.yml', packageSourceHead: 'a'.repeat(40), driverSourceHead: 'b'.repeat(40),
    windowsBuildConclusion: 'success', artifactId: 4567, artifactName: 'release-win',
    artifactDigest: `sha256:${'c'.repeat(64)}`, artifactExpired: false,
    changedFiles: ['scripts/run-windows-ui-smoke.mjs', 'scripts/windows-ui-smoke.test.mjs', 'scripts/windows-task-chat-ui.mjs',
      '.github/workflows/windows-install-smoke.yml', '.github/workflows/release.yml', 'scripts/deploy-website-release.mjs',
      'src/renderer/src/components/connectors/ManagedLarkConnection.test.ts']
  }
}

test('existing Windows acceptance binds separate driver and package heads to the original immutable artifact', () => {
  assert.deepEqual(validateWindowsSmokeSource(source()), source())
  assert.throws(() => validateWindowsSmokeSource(source(), { packageSourceHead: 'd'.repeat(40), driverSourceHead: source().driverSourceHead }))
  assert.throws(() => validateWindowsSmokeSource(source(), { packageSourceHead: source().packageSourceHead, driverSourceHead: 'd'.repeat(40) }))
})

for (const file of ['src/renderer/src/components/HelpReader.tsx', 'kun/package.json', 'package-lock.json',
  'kun/src/adapters/tool/browser-skill-tool-provider.ts', 'docs/USER_GUIDE.md',
  'electron-builder.config.cjs', 'build/icon.ico', 'scripts/prepare-runtime.cjs', 'scripts/other-chat-ui.mjs']) {
  test(`existing artifact cannot stand in for changed application source ${file}`, () => {
    assert.throws(() => validateWindowsSmokeSource({ ...source(), changedFiles: [file] }), /application or build source changed/)
  })
}

test('only the exact undistributed execution QA and opt-in live test are allowed', () => {
  for (const file of ['docs/qa/general-execution-delivery-2026-11-13.md', 'docs/qa/release-gates/v0.5.11/acceptance.md',
    'kun/tests/browser-skill-live.test.ts', 'kun/tests/local-html-acceptance-runtime.test.ts',
    'scripts/verify-packaged-startup-appearance.mjs', 'scripts/run-mac-offline-spreadsheet-journey.mjs',
    'scripts/run-mac-startup-appearance-smoke.mjs', 'scripts/run-mac-ppt-journey.mjs',
    'scripts/run-windows-offline-spreadsheet-journey.mjs', 'scripts/run-windows-offline-spreadsheet-journey.test.mjs',
    'scripts/verify-core-journeys.mjs', 'scripts/verify-core-journeys.test.mjs']) {
    assert.doesNotThrow(() => validateWindowsSmokeSource({ ...source(), changedFiles: [file] }))
  }
  for (const file of ['docs/qa/another-execution-change.md', 'kun/tests/browser-skill-live.ts', 'kun/tests/local-html-acceptance-runtime.ts',
    'kun/tests/another-acceptance-runtime.test.ts', 'kun/src/services/browser-skill-cli.ts',
    'kun/src/services/task-controller.ts', 'kun/tsconfig.build.json']) {
    assert.throws(() => validateWindowsSmokeSource({ ...source(), changedFiles: [file] }), /application or build source changed/)
  }
})

test('publication approval verification does not require rebuilding an unchanged application', () => {
  assert.doesNotThrow(() => validateWindowsSmokeSource({ ...source(), changedFiles: ['scripts/verify-release-approval.mjs'] }))
  for (const file of ['scripts/verify-release-approval.cjs', 'scripts/prepare-runtime.cjs', 'electron-builder.cjs', 'src/main/index.ts']) {
    assert.throws(() => validateWindowsSmokeSource({ ...source(), changedFiles: [file] }), /application or build source changed/)
  }
})

for (const [field, value] of [['windowsBuildConclusion', 'failure'], ['artifactExpired', true],
  ['artifactName', 'release-mac'], ['artifactDigest', ''], ['workflow', '.github/workflows/other.yml']]) {
  test(`existing artifact rejects invalid ${field}`, () => {
    assert.throws(() => validateWindowsSmokeSource({ ...source(), [field]: value }))
  })
}

test('Windows provenance keeps the actual workflow SHA and requires source evidence for an older package', t => {
  const root = mkdtempSync(join(tmpdir(), 'windows-package-source-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const file = join(root, 'source.json')
  const original = source()
  writeFileSync(file, JSON.stringify(original))
  const environment = { GITHUB_SHA: original.driverSourceHead, GITHUB_RUN_ID: '7890', GITHUB_RUN_ATTEMPT: '1',
    GITHUB_REPOSITORY: original.repository, WORKWISE_WINDOWS_SMOKE_SOURCE_FILE: file }
  const result = windowsSmokeProvenance(original.packageSourceHead, environment)
  assert.equal(result.sourceHead, original.driverSourceHead)
  assert.equal(result.driverSourceHead, original.driverSourceHead)
  assert.equal(result.packageSourceHead, original.packageSourceHead)
  assert.equal(result.packageBuild.runId, original.runId)
  assert.throws(() => windowsSmokeProvenance(original.packageSourceHead, { ...environment, WORKWISE_WINDOWS_SMOKE_SOURCE_FILE: undefined }))
  assert.throws(() => windowsSmokeProvenance(original.packageSourceHead, { ...environment, GITHUB_REPOSITORY: 'other/repo' }))
  assert.equal(windowsSmokeProvenance(original.driverSourceHead, { ...environment, WORKWISE_WINDOWS_SMOKE_SOURCE_FILE: undefined }).sourceHead, original.driverSourceHead)
})

test('Windows acceptance workflow downloads the original artifact and performs no packaging or publication', () => {
  const workflow = parse(readFileSync(new URL('../.github/workflows/windows-install-smoke.yml', import.meta.url), 'utf8'))
  const dispatchInputs = workflow.on.workflow_dispatch.inputs
  assert.ok(Object.keys(dispatchInputs).length <= 25, 'GitHub Actions limits workflow_dispatch to 25 inputs')
  const { run_published_gui_update: publishedUpdate, run_repaired_gui_update: repairedUpdate,
    published_gui_upgrade_scenario: publishedScenario, published_gui_verify_overlay: publishedOverlay,
    run_frozen_gui_update: frozenUpdate, build_private_next: buildPrivateNext,
    upgrade_0512_to_candidate: upgrade0512, upgrade_060_to_candidate: upgrade060, upgrade_061_to_candidate: upgrade061, upgrade_062_to_candidate: upgrade062, overlay_057_to_candidate: overlay057, web_ppt_journey: webPptJourney,
    run_repaired_marketplace_install: marketplaceInstall, run_private_video_evaluation: privateVideoEvaluation,
    run_mac_startup_appearance: macStartup,
    package_run_id: packageRun, ...inspectionInputs } = dispatchInputs
  assert.equal(publishedUpdate.default, false)
  assert.equal(publishedScenario.default, 'released-056-to-057')
  assert.equal(publishedOverlay.default, false)
  assert.equal(workflow.on.workflow_call.inputs.published_gui_upgrade_scenario, undefined)
  assert.equal(workflow.on.workflow_call.inputs.published_gui_verify_overlay, undefined)
  assert.equal(repairedUpdate.default, false)
  assert.equal(marketplaceInstall.default, false)
  assert.equal(frozenUpdate.default, false)
  assert.equal(upgrade0512.default, false)
  assert.equal(upgrade060.default, false)
  assert.equal(upgrade061.default, false)
  assert.equal(upgrade062.default, false)
  assert.equal(overlay057.default, false)
  assert.equal(webPptJourney.default, 'off')
  assert.deepEqual(webPptJourney.options, ['off', 'controlled', 'live', 'browser-fallback'])
  assert.equal(privateVideoEvaluation.default, false)
  assert.equal(macStartup.default, false)
  assert.equal(buildPrivateNext.default, true)
  assert.equal(packageRun.required, false)
  assert.deepEqual(workflow.on.workflow_call.inputs, { package_run_id: { ...packageRun, required: true }, ...inspectionInputs })
  assert.deepEqual(workflow.permissions, { contents: 'read', actions: 'read' })
  const steps = workflow.jobs['windows-install'].steps
  assert.doesNotMatch(workflow.jobs['windows-install'].if, /inputs\.upgrade_0512_to_candidate|inputs\.upgrade_060_to_candidate|inputs\.upgrade_061_to_candidate|inputs\.upgrade_062_to_candidate|inputs\.overlay_057_to_candidate/)
  const installedUi = steps.find(step => step.name === 'Install, inspect the Chinese UI and uninstall the temporary instance').env
  assert.equal(installedUi.RAILWISE_WINDOWS_STARTUP_APPEARANCE_SMOKE, '${{ inputs.run_startup_appearance }}')
  assert.equal(installedUi.RAILWISE_WINDOWS_WEB_PPT_BROWSER_FALLBACK, "${{ inputs.web_ppt_journey == 'browser-fallback' }}")
  assert.match(installedUi.RAILWISE_WINDOWS_WEB_PPT_SMOKE, /browser-fallback/)
  const download = steps.find(step => step.uses === 'actions/download-artifact@v4')
  assert.equal(download.with['artifact-ids'], '${{ steps.source.outputs.artifact_id }}')
  assert.equal(download.with['run-id'], '${{ inputs.package_run_id }}')
  const commands = steps.map(step => step.run ?? '').join('\n')
  assert.match(commands, /prepare-windows-install-smoke/)
  assert.match(commands, /run-windows-install-smoke\.ps1/)
  assert.doesNotMatch(commands, /dist:|publish-r2|gh release|deploy-/)
  const frozen = workflow.jobs['windows-frozen-gui-update']
  assert.match(frozen.strategy.matrix.entry, /\["overlay","sidebar","settings"\]/)
  const mixedMode = frozen.steps.find(step => step.name === 'Validate exclusive acceptance scope')
  assert.doesNotMatch(mixedMode.env.HAS_OTHER_CASE, /run_startup_appearance/)
  assert.match(mixedMode.run, /OVERLAY_0511 -eq 'true' -and \(\$env:UPGRADE_0512 -eq 'true' -or \$env:UPGRADE_060 -eq 'true' -or \$env:UPGRADE_061 -eq 'true' -or \$env:UPGRADE_062 -eq 'true'\)/)
  const invoke = frozen.steps.find(step => step.name === 'Exercise native update or the exact overlay fallback and reopen the existing conversation')
  assert.match(invoke.env.CANDIDATE_UPGRADE_BASELINE, /matrix\.entry != 'overlay'/)
  assert.match(invoke.run, /CANDIDATE_UPGRADE_BASELINE/)
  const retain = frozen.steps.find(step => step.name === 'Retain exact-package Windows updater evidence')
  assert.match(retain.with.name, /inputs\.upgrade_062_to_candidate/)
})

test('existing Windows package routing excludes every other release action and has independent concurrency', () => {
  const workflow = parse(readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8'))
  assert.equal(workflow.on.workflow_dispatch.inputs.existing_windows_package_run_id.default, '')
  const acceptance = workflow.jobs['existing-windows-package-acceptance']
  assert.equal(acceptance.uses, './.github/workflows/windows-install-smoke.yml')
  assert.equal(acceptance.with.package_run_id, '${{ inputs.existing_windows_package_run_id }}')
  assert.equal(acceptance.if, "${{ github.event_name == 'workflow_dispatch' && inputs.existing_windows_package_run_id != '' }}")
  for (const [name, job] of Object.entries(workflow.jobs)) {
    if (name === 'existing-windows-package-acceptance') continue
    assert.ok(job.if.endsWith(" && inputs.existing_windows_package_run_id == '' }}"), `${name} must skip during existing-package inspection`)
  }
  assert.match(workflow.concurrency.group, /inputs.existing_windows_package_run_id != '' && format\('windows-package-\{0\}', github.run_id\)/)
})

test('existing-package task execution is explicitly opted in without changing release publishing', () => {
  const workflow = parse(readFileSync(new URL('../.github/workflows/windows-install-smoke.yml', import.meta.url), 'utf8'))
  for (const trigger of ['workflow_call', 'workflow_dispatch']) {
    assert.deepEqual(workflow.on[trigger].inputs.run_task_execution, {
      description: 'Run real installed task tools, HTML file verification and daily schedule readback with a local model protocol fixture',
      type: 'boolean', required: false, default: false
    })
  }
  const install = workflow.jobs['windows-install'].steps.find(step => step.name === 'Install, inspect the Chinese UI and uninstall the temporary instance')
  assert.equal(install.env.RAILWISE_WINDOWS_TASK_SMOKE, '${{ inputs.run_task_execution }}')
})
