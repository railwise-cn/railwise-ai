import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CapabilityRegistry } from './capability-registry.js'
import { LocalToolHost } from './local-tool-host.js'
import {
  PPTX_INSERT_IMAGE_TOOL_NAME,
  PPTX_PROPOSE_OPERATIONS_TOOL_NAME,
  buildPptxToolProviders
} from './pptx-tool-provider.js'
import type { ToolHostContext } from '../../ports/tool-host.js'

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
)

describe('pptx-tool-provider', () => {
  let workspace = ''

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'kun-pptx-tool-'))
  })

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true })
  })

  function buildContext(withGuiPptx: boolean): ToolHostContext {
    return {
      threadId: 'thread_pptx',
      turnId: 'turn_pptx',
      workspace,
      approvalPolicy: 'auto',
      sandboxMode: 'workspace-write',
      abortSignal: new AbortController().signal,
      awaitApproval: async () => 'allow',
      ...(withGuiPptx
        ? {
            guiPptx: {
              workspaceRoot: workspace,
              documentId: 'doc_1',
              slideId: 'slide_1',
              slideIndex: 0,
              revision: 3
            }
          }
        : {})
    }
  }

  it('advertises structured PPTX proposal tools only when guiPptx context is present', async () => {
    const built = buildPptxToolProviders()
    const host = new LocalToolHost({ registry: new CapabilityRegistry(built.providers) })
    expect(await host.listTools(buildContext(false))).toEqual([])
    const names = (await host.listTools(buildContext(true))).map((tool) => tool.name)
    expect(names).toEqual([PPTX_PROPOSE_OPERATIONS_TOOL_NAME, PPTX_INSERT_IMAGE_TOOL_NAME])
  })

  it('validates and returns a structured pptxProposal from pptx_propose_operations', async () => {
    const built = buildPptxToolProviders()
    const host = new LocalToolHost({ registry: new CapabilityRegistry(built.providers) })
    const result = await host.execute(
      {
        callId: 'call_pptx_1',
        toolName: PPTX_PROPOSE_OPERATIONS_TOOL_NAME,
        arguments: {
          summary: 'Update heading color and add a subtitle',
          updates: [{ element_id: 'el_title', patch: { text: 'New Title', textStyle: { color: '#1E3A5F' } } }],
          additions: [{ type: 'text', x: 80, y: 180, width: 600, height: 60, text: 'Subtitle' }],
          slide_ops: [{ kind: 'add', after_index: 0 }]
        }
      },
      buildContext(true)
    )
    expect(result.item.kind).toBe('tool_result')
    if (result.item.kind !== 'tool_result') throw new Error('expected tool_result')
    expect(result.item.isError).not.toBe(true)
    expect(result.item.output).toMatchObject({
      ok: true,
      status: 'pending_pptx_proposal',
      pptxProposal: {
        schema: 'workwise.pptx.proposal',
        version: 1,
        documentId: 'doc_1',
        slideId: 'slide_1',
        slideIndex: 0,
        revision: 3,
        summary: 'Update heading color and add a subtitle',
        updates: [{ elementId: 'el_title', patch: { text: 'New Title', textStyle: { color: '#1E3A5F' } } }],
        additions: [{ type: 'text', x: 80, y: 180, width: 600, height: 60, text: 'Subtitle' }],
        deletions: [],
        slideOps: [{ kind: 'add', afterIndex: 0 }]
      }
    })
  })

  it('encodes a safe workspace PNG via pptx_insert_image into an image addition proposal', async () => {
    await writeFile(join(workspace, 'diagram.png'), TINY_PNG)
    const built = buildPptxToolProviders()
    const host = new LocalToolHost({ registry: new CapabilityRegistry(built.providers) })
    const result = await host.execute(
      {
        callId: 'call_pptx_img',
        toolName: PPTX_INSERT_IMAGE_TOOL_NAME,
        arguments: {
          image_path: 'diagram.png',
          x: 100,
          y: 120,
          width: 400,
          height: 240
        }
      },
      buildContext(true)
    )
    expect(result.item.kind).toBe('tool_result')
    if (result.item.kind !== 'tool_result') throw new Error('expected tool_result')
    expect(result.item.isError).not.toBe(true)
    expect(result.item.output).toMatchObject({
      ok: true,
      pptxProposal: {
        additions: [
          {
            type: 'image',
            name: 'diagram.png',
            x: 100,
            y: 120,
            width: 400,
            height: 240,
            src: expect.stringMatching(/^data:image\/png;base64,/)
          }
        ]
      }
    })
  })
})
