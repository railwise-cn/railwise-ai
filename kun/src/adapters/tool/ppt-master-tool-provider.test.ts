import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { buildPptMasterToolProviders } from './ppt-master-tool-provider.js'
import type { ToolHostContext } from '../../ports/tool-host.js'

const cleanup: string[] = []
afterEach(async () => {
  for (const dir of cleanup.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

describe('ppt-master native tool provider', () => {
  it('initializes project structure and exports valid pptx with generatedFiles metadata without host shell', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'railwise-ppt-provider-'))
    cleanup.push(workspace)
    const skillRoot = join(process.cwd(), '..', 'src', 'asset', 'skills', 'ppt-master')
    const built = buildPptMasterToolProviders({
      skillRoot,
      runner: async ({ outputPath }) => {
        await writeFile(outputPath, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]))
      }
    })
    expect(built.available).toBe(true)
    const tools = built.providers[0]!.tools
    const initTool = tools.find((tool) => tool.name === 'ppt_master_init_project')
    const exportTool = tools.find((tool) => tool.name === 'ppt_master_export')
    expect(initTool).toBeDefined()
    expect(exportTool).toBeDefined()

    const context: ToolHostContext = {
      threadId: 'thr_ppt',
      turnId: 'turn_ppt',
      workspace,
      activeSkillIds: ['ppt-master'],
      approvalPolicy: 'auto',
      sandboxMode: 'workspace-write',
      abortSignal: new AbortController().signal,
      awaitApproval: async () => 'allow'
    }

    const initResult = await initTool!.execute({
      project_path: 'railwise-deck',
      title: '宁波睿威工程技术有限公司介绍',
      format: 'ppt169',
      slide_count: 20
    }, context)
    expect(initResult.output).toMatchObject({
      ok: true,
      projectPath: 'railwise-deck',
      svgOutputDir: 'railwise-deck/svg_output',
      format: 'ppt169',
      viewBox: '0 0 1280 720'
    })
    const manifest = JSON.parse(await readFile(join(workspace, 'railwise-deck', 'project.json'), 'utf8'))
    expect(manifest).toMatchObject({
      title: '宁波睿威工程技术有限公司介绍',
      format: 'ppt169',
      targetSlideCount: 20
    })
    const specLock = await readFile(join(workspace, 'railwise-deck', 'spec_lock.md'), 'utf8')
    expect(specLock).toContain('<!-- ppt-master-schema: spec-lock/v1 -->')
    expect(specLock).toContain('- primary_language: zh-CN')
    expect(specLock).toContain('- mode: flat')
    expect(specLock).toContain('- P20: anchor')

    await writeFile(
      join(workspace, 'railwise-deck', 'svg_output', 'slide_01.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720"><rect width="1280" height="720" fill="#0f172a"/><text x="80" y="160" fill="#ffffff">宁波睿威</text></svg>',
      'utf8'
    )

    const exportResult = await exportTool!.execute({
      project_path: 'railwise-deck',
      output_path: 'railwise-deck/宁波睿威工程技术有限公司介绍.pptx',
      source: 'output',
      format: 'ppt169'
    }, context)
    expect(exportResult.output).toMatchObject({
      ok: true,
      format: 'pptx',
      path: 'railwise-deck/宁波睿威工程技术有限公司介绍.pptx',
      generatedFiles: [
        expect.objectContaining({
          name: '宁波睿威工程技术有限公司介绍.pptx',
          relativePath: 'railwise-deck/宁波睿威工程技术有限公司介绍.pptx'
        })
      ]
    })
  })
})
