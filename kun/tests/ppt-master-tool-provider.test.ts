import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CapabilityRegistry } from '../src/adapters/tool/capability-registry.js'
import { LocalToolHost } from '../src/adapters/tool/local-tool-host.js'
import { ExecutionGrantSchema } from '../src/contracts/permissions.js'
import {
  buildPptMasterToolProviders,
  type PptMasterExportRunner,
  type PptMasterInspectReferenceRunner,
  type PptMasterQualityCheckRunner,
  type PptMasterQuickVerifyRunner
} from '../src/adapters/tool/ppt-master-tool-provider.js'

describe('PPT Master export tool provider', () => {
  let root = ''
  let workspace = ''
  let skillRoot = ''

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'ppt-master-tool-')))
    workspace = join(root, 'workspace')
    skillRoot = join(root, 'bundled-ppt-master')
    await mkdir(join(workspace, 'deck', 'svg_output'), { recursive: true })
    await mkdir(join(skillRoot, 'scripts'), { recursive: true })
    await writeFile(join(skillRoot, 'scripts', 'svg_to_pptx.py'), '# bundled exporter\n', 'utf8')
    await writeFile(join(workspace, 'deck', 'svg_output', '01.svg'), [
      '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">',
      '<rect width="1280" height="720" fill="#0a1628"/>',
      '</svg>'
    ].join(''), 'utf8')
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('only advertises for ppt-master and returns a real PPTX artifact', async () => {
    const runner = vi.fn<PptMasterExportRunner>(async ({ outputPath }) => {
      await writeFile(outputPath, 'pptx-bytes', 'utf8')
    })
    const built = buildPptMasterToolProviders({ skillRoot, runner })
    const host = new LocalToolHost({
      registry: new CapabilityRegistry(built.providers)
    })
    const baseContext = {
      threadId: 'thread_1',
      turnId: 'turn_1',
      workspace,
      approvalPolicy: 'auto' as const,
      sandboxMode: 'workspace-write' as const,
      abortSignal: new AbortController().signal,
      awaitApproval: async () => 'allow' as const
    }

    expect(await host.listTools(baseContext)).toEqual([])
    const context = { ...baseContext, activeSkillIds: ['ppt-master'] }
    expect((await host.listTools(context)).map((tool) => tool.name)).toEqual([
      'ppt_master_init_project',
      'ppt_master_export',
      'ppt_master_quality_check',
      'ppt_master_quick_verify',
      'ppt_master_inspect_reference',
      'ppt_master_env'
    ])

    const result = await host.execute({
      callId: 'call_1',
      toolName: 'ppt_master_export',
      arguments: {
        project_path: 'deck',
        output_path: 'deliverables/agent-guide.pptx',
        source: 'output',
        format: 'ppt169'
      }
    }, context)

    expect(result.item).toMatchObject({
      kind: 'tool_result',
      isError: false,
      output: {
        ok: true,
        format: 'pptx',
        generatedFiles: [{
          name: 'agent-guide.pptx',
          relativePath: 'deliverables/agent-guide.pptx'
        }]
      }
    })
    expect(runner).toHaveBeenCalledWith(expect.objectContaining({
      projectPath: join(workspace, 'deck'),
      outputPath: join(workspace, 'deliverables', 'agent-guide.pptx'),
      source: 'output',
      format: 'ppt169'
    }))
  })

  it('rejects non-PPTX outputs and external SVG resources', async () => {
    const runner = vi.fn<PptMasterExportRunner>(async () => undefined)
    const built = buildPptMasterToolProviders({ skillRoot, runner })
    const host = new LocalToolHost({ registry: new CapabilityRegistry(built.providers) })
    const context = {
      threadId: 'thread_1',
      turnId: 'turn_1',
      workspace,
      activeSkillIds: ['ppt-master'],
      approvalPolicy: 'auto' as const,
      sandboxMode: 'workspace-write' as const,
      abortSignal: new AbortController().signal,
      awaitApproval: async () => 'allow' as const
    }

    const htmlResult = await host.execute({
      callId: 'call_html',
      toolName: 'ppt_master_export',
      arguments: { project_path: 'deck', output_path: 'slides.html' }
    }, context)
    expect(htmlResult.item).toMatchObject({ kind: 'tool_result', isError: true })
    expect(JSON.stringify(htmlResult.item)).toContain('output_path must end in .pptx')

    await writeFile(
      join(workspace, 'deck', 'svg_output', '01.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://example.com/image.png"/></svg>',
      'utf8'
    )
    const unsafeResult = await host.execute({
      callId: 'call_unsafe',
      toolName: 'ppt_master_export',
      arguments: { project_path: 'deck', output_path: 'slides.pptx' }
    }, context)
    expect(unsafeResult.item).toMatchObject({ kind: 'tool_result', isError: true })
    expect(JSON.stringify(unsafeResult.item)).toContain('external resource reference')
    expect(runner).not.toHaveBeenCalled()
  })

  it('enforces the task write grant on the PPTX output path', async () => {
    const runner = vi.fn<PptMasterExportRunner>(async ({ outputPath }) => {
      await writeFile(outputPath, 'pptx-bytes', 'utf8')
    })
    const built = buildPptMasterToolProviders({ skillRoot, runner })
    const host = new LocalToolHost({ registry: new CapabilityRegistry(built.providers) })
    const context = {
      threadId: 'thread_1', turnId: 'turn_1', workspace, activeSkillIds: ['ppt-master'],
      approvalPolicy: 'auto' as const, sandboxMode: 'workspace-write' as const,
      abortSignal: new AbortController().signal, awaitApproval: async () => 'allow' as const,
      executionGrant: ExecutionGrantSchema.parse({
        id: 'grant_1', taskId: 'task_1', threadId: 'thread_1', turnId: 'turn_1', workspaceRoot: workspace,
        workspaceTrust: 'workspace-write', agentTrust: 'workspace-write', approvalPolicy: 'auto', sandboxMode: 'workspace-write',
        pathAllowlist: [join(workspace, 'deck')], readPathAllowlist: [workspace], writePathAllowlist: [join(workspace, 'deck')],
        networkAllowlist: [], connectorScopes: [], externalTargets: [], workspaceRevision: 1, agentRevision: 0,
        revision: 1, idempotencyKey: 'grant_1', issuedAt: new Date().toISOString()
      })
    }

    const denied = await host.execute({ callId: 'outside', toolName: 'ppt_master_export',
      arguments: { project_path: 'deck', output_path: 'outside.pptx' } }, context)
    expect(denied.item).toMatchObject({ kind: 'tool_result', isError: true, output: { code: 'workspace_path_blocked' } })
    expect(runner).not.toHaveBeenCalled()

    const accepted = await host.execute({ callId: 'inside', toolName: 'ppt_master_export',
      arguments: { project_path: 'deck', output_path: 'deck/result.pptx' } }, context)
    expect(accepted.item).toMatchObject({ kind: 'tool_result', isError: false, output: { ok: true,
      generatedFiles: [{ relativePath: 'deck/result.pptx', sha256: expect.stringMatching(/^[a-f0-9]{64}$/) }] } })
    expect(runner).toHaveBeenCalledTimes(1)
  })

  it('runs the bundled quality gate with workspace-bound reports and a bounded summary', async () => {
    const qualityCheckRunner = vi.fn<PptMasterQualityCheckRunner>(async ({ projectPath, stage }) => {
      await mkdir(join(projectPath, 'validation'), { recursive: true })
      return {
        exitCode: 0,
        reportPath: 'deck/validation/svg_quality_report.json',
        report: {
          schema: 'ppt-master.svg-quality-report.v1', stage,
          summary: { checked: 1, errors: 0, warnings: 1 },
          categories: {
            blocking: { count: 0, issues: [] },
            introduced: { count: 1, issues: [] }
          }
        }
      }
    })
    const built = buildPptMasterToolProviders({ skillRoot, qualityCheckRunner })
    const host = new LocalToolHost({ registry: new CapabilityRegistry(built.providers) })
    const context = {
      threadId: 'thread_1', turnId: 'turn_1', workspace, activeSkillIds: ['ppt-master'],
      approvalPolicy: 'auto' as const, sandboxMode: 'workspace-write' as const,
      abortSignal: new AbortController().signal, awaitApproval: async () => 'allow' as const
    }

    expect((await host.listTools(context)).map(tool => tool.name)).toContain('ppt_master_quality_check')
    expect(await host.listTools({ ...context, activeSkillIds: [] })).toEqual([])
    const result = await host.execute({
      callId: 'quality-check', toolName: 'ppt_master_quality_check',
      arguments: { project_path: 'deck', stage: 'final' }
    }, context)

    expect(result.item).toMatchObject({ kind: 'tool_result', isError: false, output: {
      ok: true, stage: 'final', reportPath: 'deck/validation/svg_quality_report.json',
      exitCode: 0, blockingCount: 0, warningCount: 1,
      summary: { checked: 1, errors: 0, warnings: 1 }
    } })
    expect(qualityCheckRunner).toHaveBeenCalledWith(expect.objectContaining({
      workspaceRoot: workspace, projectPath: join(workspace, 'deck'), stage: 'final'
    }))
  })

  it('assigns a stable export error code without replacing an existing policy code', async () => {
    const failed = buildPptMasterToolProviders({ skillRoot, runner: async () => { throw new Error('specific exporter failure') } })
    const host = new LocalToolHost({ registry: new CapabilityRegistry(failed.providers) })
    const context = {
      threadId: 'thread_1', turnId: 'turn_1', workspace, activeSkillIds: ['ppt-master'],
      approvalPolicy: 'auto' as const, sandboxMode: 'workspace-write' as const,
      abortSignal: new AbortController().signal, awaitApproval: async () => 'allow' as const
    }
    const result = await host.execute({
      callId: 'export-failed', toolName: 'ppt_master_export',
      arguments: { project_path: 'deck', output_path: 'deck/result.pptx' }
    }, context)
    expect(result.item).toMatchObject({ kind: 'tool_result', isError: true,
      output: { code: 'ppt_master_export_failed', error: 'specific exporter failure' } })
  })

  it('fails closed without silent image fallback when both sidecar and Python are unavailable', async () => {
    const prevSidecar = process.env.WORKWISE_PPT_MASTER_SIDECAR
    delete process.env.WORKWISE_PPT_MASTER_SIDECAR
    try {
      const built = buildPptMasterToolProviders({
        skillRoot,
        pythonCommand: join(root, 'missing-python')
      })
      const host = new LocalToolHost({ registry: new CapabilityRegistry(built.providers) })
      const context = {
        threadId: 'thread_1',
        turnId: 'turn_1',
        workspace,
        activeSkillIds: ['ppt-master'],
        approvalPolicy: 'auto' as const,
        sandboxMode: 'workspace-write' as const,
        abortSignal: new AbortController().signal,
        awaitApproval: async () => 'allow' as const
      }

      const result = await host.execute({
        callId: 'call_portable',
        toolName: 'ppt_master_export',
        arguments: { project_path: 'deck', output_path: 'portable.pptx' }
      }, context)

      expect(result.item).toMatchObject({
        kind: 'tool_result',
        isError: true,
        output: {
          code: 'ppt_master_export_failed'
        }
      })
    } finally {
      if (prevSidecar !== undefined) process.env.WORKWISE_PPT_MASTER_SIDECAR = prevSidecar
    }
  })

  it('exposes ppt_master_quick_verify, ppt_master_inspect_reference, and draft/publish_draft export flows', async () => {
    const runner = vi.fn<PptMasterExportRunner>(async (input) => {
      if (input.publishDraft) {
        const exportsDir = join(input.projectPath, 'exports')
        await mkdir(exportsDir, { recursive: true })
        const published = join(exportsDir, 'deck_20261222_120000.pptx')
        await writeFile(published, 'published-pptx-bytes', 'utf8')
        return { outputPath: published, reportPath: join(input.projectPath, 'validation', 'deck_20261222_120000.report.json') }
      }
      await writeFile(input.outputPath, 'draft-pptx-bytes', 'utf8')
    })
    const quickVerifyRunner = vi.fn<PptMasterQuickVerifyRunner>(async ({ projectPath, mode }) => {
      await mkdir(join(projectPath, 'validation', 'preview'), { recursive: true })
      await writeFile(join(projectPath, 'validation', 'preview', 'draft.pptx'), 'staged-draft', 'utf8')
      return {
        exitCode: 0,
        receipt: { status: 'passed', mode, slide_count: 1, delivery: { status: 'passed', blockers: 0, warnings: 0 } }
      }
    })
    const inspectReferenceRunner = vi.fn<PptMasterInspectReferenceRunner>(async () => ({
      exitCode: 0,
      receipt: {
        index_path: 'analysis/reference_decks/index.json',
        references: [{ name: 'ref.pptx', slide_count: 3 }]
      }
    }))

    await writeFile(join(workspace, 'ref.pptx'), 'fake-ref-pptx', 'utf8')
    const built = buildPptMasterToolProviders({
      skillRoot,
      runner,
      quickVerifyRunner,
      inspectReferenceRunner
    })
    const host = new LocalToolHost({ registry: new CapabilityRegistry(built.providers) })
    const context = {
      threadId: 'thread_v8',
      turnId: 'turn_v8',
      workspace,
      activeSkillIds: ['ppt-master'],
      approvalPolicy: 'auto' as const,
      sandboxMode: 'workspace-write' as const,
      abortSignal: new AbortController().signal,
      awaitApproval: async () => 'allow' as const
    }

    const qv = await host.execute({
      callId: 'qv_1',
      toolName: 'ppt_master_quick_verify',
      arguments: { project_path: 'deck', mode: 'quick', skip_preview: true }
    }, context)
    expect(qv.item).toMatchObject({
      kind: 'tool_result',
      isError: false,
      output: { ok: true, mode: 'quick', status: 'passed', draftPath: 'deck/validation/preview/draft.pptx' }
    })
    expect(quickVerifyRunner).toHaveBeenCalledWith(expect.objectContaining({
      projectPath: join(workspace, 'deck'),
      mode: 'quick',
      skipPreview: true,
      skipExpand: false
    }))

    const ref = await host.execute({
      callId: 'ref_1',
      toolName: 'ppt_master_inspect_reference',
      arguments: { project_path: 'deck', reference_paths: ['ref.pptx'], skip_preview: true }
    }, context)
    expect(ref.item).toMatchObject({
      kind: 'tool_result',
      isError: false,
      output: { ok: true, indexPath: 'analysis/reference_decks/index.json', references: [{ name: 'ref.pptx', slide_count: 3 }] }
    })

    const draftRes = await host.execute({
      callId: 'draft_1',
      toolName: 'ppt_master_export',
      arguments: { project_path: 'deck', draft: true }
    }, context)
    expect(draftRes.item).toMatchObject({
      kind: 'tool_result',
      isError: false,
      output: { ok: true, draft: true, path: 'deck/validation/preview/draft.pptx' }
    })

    const pubRes = await host.execute({
      callId: 'pub_1',
      toolName: 'ppt_master_export',
      arguments: { project_path: 'deck', publish_draft: true }
    }, context)
    expect(pubRes.item).toMatchObject({
      kind: 'tool_result',
      isError: false,
      output: { ok: true, publishedDraft: true, path: 'deck/exports/deck_20261222_120000.pptx' }
    })

    const conflicting = await host.execute({
      callId: 'bad_1',
      toolName: 'ppt_master_export',
      arguments: { project_path: 'deck', draft: true, publish_draft: true }
    }, context)
    expect(conflicting.item).toMatchObject({ kind: 'tool_result', isError: true })
    expect(JSON.stringify(conflicting.item)).toContain('mutually exclusive')
  })
})
