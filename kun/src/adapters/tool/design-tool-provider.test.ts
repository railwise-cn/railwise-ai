import { describe, expect, it } from 'vitest'
import type { ToolHostContext } from '../../ports/tool-host.js'
import { CapabilityRegistry } from './capability-registry.js'
import { buildDesignToolProviders } from './design-tool-provider.js'

function context(withDesign = true): ToolHostContext {
  return {
    threadId: 'thread',
    turnId: 'turn',
    workspace: '/tmp/workwise-design',
    threadMode: 'agent',
    approvalPolicy: 'auto',
    sandboxMode: 'workspace-write',
    ...(withDesign
      ? {
          guiDesign: {
            workspaceRoot: '/tmp/workwise-design',
            documentId: 'design_1',
            pageId: 'page_1',
            expectedRevision: 7
          }
        }
      : {}),
    abortSignal: new AbortController().signal,
    awaitApproval: async () => 'allow'
  }
}

describe('Design canvas tool provider', () => {
  it('advertises the safe canvas command bridge for an explicit Design turn', () => {
    const registry = new CapabilityRegistry(buildDesignToolProviders().providers)
    expect(registry.listTools(context()).map((tool) => tool.name)).toContain(
      'design_apply_canvas_commands'
    )
  })

  it('does not advertise the canvas command bridge to an ordinary agent turn', () => {
    const registry = new CapabilityRegistry(buildDesignToolProviders().providers)
    expect(registry.listTools(context(false)).map((tool) => tool.name)).not.toContain(
      'design_apply_canvas_commands'
    )
  })

  it('returns a renderer-scoped command instead of writing a disconnected SVG file', async () => {
    const registry = new CapabilityRegistry(buildDesignToolProviders().providers)
    const { tool } = registry.resolveTool('design_apply_canvas_commands', context(), 'design')
    const result = await tool.execute(
      {
        document_id: 'design_1',
        page_id: 'page_1',
        expected_revision: 7,
        idempotency_key: 'turn-1-command-1',
        operations: [
          {
            kind: 'add',
            element: {
              type: 'text',
              x: 120,
              y: 80,
              w: 480,
              h: 90,
              text: '阶段 E',
              font_size: 42,
              fill: '1E3A5F'
            }
          }
        ]
      },
      context()
    )

    expect(result.isError).not.toBe(true)
    expect(result.output).toMatchObject({
      ok: true,
      status: 'pending_canvas_apply',
      message: expect.stringContaining('Validated and queued 1 Design canvas operation'),
      designCanvasCommand: {
        schema: 'workwise.design.command',
        version: 1,
        workspaceRoot: '/tmp/workwise-design',
        documentId: 'design_1',
        pageId: 'page_1',
        expectedRevision: 7,
        operations: [
          {
            kind: 'add',
            element: {
              type: 'text',
              x: 120,
              y: 80,
              w: 480,
              h: 90,
              text: '阶段 E',
              fontSize: 42,
              fill: '1E3A5F'
            }
          }
        ]
      }
    })
  })

  it('adds a visible default style when the model omits fill and stroke', async () => {
    const registry = new CapabilityRegistry(buildDesignToolProviders().providers)
    const { tool } = registry.resolveTool('design_apply_canvas_commands', context(), 'design')
    const result = await tool.execute(
      {
        document_id: 'design_1',
        page_id: 'page_1',
        expected_revision: 7,
        idempotency_key: 'turn-1-visible-default',
        operations: [
          {
            kind: 'add',
            element: {
              type: 'path',
              x: 0,
              y: 0,
              w: 1080,
              h: 1080,
              path_data: 'M 10 10 L 90 10 L 50 90 Z'
            }
          }
        ]
      },
      context()
    )

    expect(result.output).toMatchObject({
      designCanvasCommand: {
        operations: [{
          kind: 'add',
          element: {
            type: 'path',
            stroke: 'C41E3A',
            strokeWidth: 2
          }
        }]
      }
    })
  })

  it('normalizes the SVG-like style and path aliases used by Design models', async () => {
    const registry = new CapabilityRegistry(buildDesignToolProviders().providers)
    const { tool } = registry.resolveTool('design_apply_canvas_commands', context(), 'design')
    const result = await tool.execute(
      {
        document_id: 'design_1',
        page_id: 'page_1',
        expected_revision: 7,
        idempotency_key: 'turn-1-teal-logo',
        operations: [{
          kind: 'add',
          element: {
            type: 'path',
            x: 0,
            y: 0,
            w: 1080,
            h: 1080,
            path: 'M 400 300 L 400 780',
            style: {
              fill: 'none',
              stroke: '#0D9488',
              strokeWidth: 56,
              strokeLinecap: 'round'
            }
          }
        }]
      },
      context()
    )

    expect(result.isError).not.toBe(true)
    expect(result.output).toMatchObject({
      designCanvasCommand: {
        operations: [{
          kind: 'add',
          element: {
            type: 'path',
            pathData: 'M 400 300 L 400 780',
            stroke: '0D9488',
            strokeWidth: 56,
            strokeLinecap: 'round'
          }
        }]
      }
    })
    expect(
      (result.output as {
        designCanvasCommand: { operations: Array<{ element: Record<string, unknown> }> }
      }).designCanvasCommand.operations[0].element
    ).not.toHaveProperty('fill')
  })

  it('normalizes nested SVG-like paint updates and preserves explicit no-fill', async () => {
    const registry = new CapabilityRegistry(buildDesignToolProviders().providers)
    const { tool } = registry.resolveTool('design_apply_canvas_commands', context(), 'design')
    const result = await tool.execute(
      {
        document_id: 'design_1',
        page_id: 'page_1',
        expected_revision: 7,
        idempotency_key: 'turn-1-update-teal-stroke',
        operations: [{
          kind: 'update',
          element_id: 'element_1',
          patch: {
            style: {
              fill: 'none',
              stroke: '#0D9488',
              strokeWidth: 32,
              strokeLinecap: 'round',
              strokeLinejoin: 'round'
            }
          }
        }]
      },
      context()
    )

    expect(result.isError).not.toBe(true)
    expect(result.output).toMatchObject({
      designCanvasCommand: {
        operations: [{
          kind: 'update',
          elementId: 'element_1',
          patch: {
            fill: null,
            stroke: '0D9488',
            strokeWidth: 32,
            strokeLinecap: 'round',
            strokeLinejoin: 'round'
          }
        }]
      }
    })
  })

  it('rejects canvas arguments that no longer match the granted Design context', async () => {
    const registry = new CapabilityRegistry(buildDesignToolProviders().providers)
    const { tool } = registry.resolveTool('design_apply_canvas_commands', context(), 'design')
    const result = await tool.execute(
      {
        document_id: 'other_design',
        page_id: 'page_1',
        expected_revision: 7,
        idempotency_key: 'turn-1-command-stale',
        operations: [{ kind: 'remove', element_ids: ['element_1'] }]
      },
      context()
    )
    expect(result).toMatchObject({
      isError: true,
      output: {
        error: expect.stringContaining('stale_request')
      }
    })
  })

  it('rejects unsafe element input before the renderer sees it', async () => {
    const registry = new CapabilityRegistry(buildDesignToolProviders().providers)
    const { tool } = registry.resolveTool('design_apply_canvas_commands', context(), 'design')
    const result = await tool.execute(
      {
        document_id: 'design_1',
        page_id: 'page_1',
        expected_revision: 7,
        idempotency_key: 'turn-1-command-2',
        operations: [
          {
            kind: 'add',
            element: {
              type: 'foreignObject',
              x: 0,
              y: 0,
              w: 100,
              h: 100
            }
          }
        ]
      },
      context()
    )
    expect(result).toMatchObject({
      isError: true,
      output: {
        error: expect.stringContaining('add.element.type')
      }
    })
  })

  it('accepts preset and image element additions with required identifiers', async () => {
    const provider = buildDesignToolProviders().providers[0]!
    const tool = provider.tools.find((item) => item.name === 'design_apply_canvas_commands')!
    const result = await tool.execute(
      {
        document_id: 'design_1',
        page_id: 'page_1',
        expected_revision: 7,
        idempotency_key: 'turn-1-command-3',
        operations: [
          { kind: 'add', element: { type: 'preset', preset_name: 'rightArrow', x: 10, y: 20, w: 180, h: 90 } },
          { kind: 'add', element: { type: 'image', image_asset_id: 'asset_hero', x: 200, y: 20, w: 320, h: 180 } }
        ]
      },
      context()
    )
    expect(result.isError).toBeUndefined()
    expect(result.output).toMatchObject({
      ok: true,
      designCanvasCommand: {
        operations: [
          { kind: 'add', element: expect.objectContaining({ type: 'preset', presetName: 'rightArrow' }) },
          { kind: 'add', element: expect.objectContaining({ type: 'image', imageAssetId: 'asset_hero' }) }
        ]
      }
    })
  })

  it('supports V2 connector, rx/ry, stroke_dasharray and markers in design_apply_canvas_commands', async () => {
    const registry = new CapabilityRegistry(buildDesignToolProviders().providers)
    const { tool } = registry.resolveTool('design_apply_canvas_commands', context(), 'design')
    const result = await tool.execute(
      {
        document_id: 'design_1',
        page_id: 'page_1',
        expected_revision: 7,
        idempotency_key: 'turn-v2-primitives',
        operations: [
          {
            kind: 'add',
            element: {
              type: 'rect',
              x: 100,
              y: 100,
              w: 180,
              h: 80,
              rx: 12,
              ry: 12,
              stroke: '#1E3A5F',
              stroke_dasharray: 'dashed'
            }
          },
          {
            kind: 'add',
            element: {
              type: 'connector',
              x: 280,
              y: 140,
              w: 120,
              h: 60,
              from_element_id: 'node_a',
              to_element_id: 'node_b',
              routing: 'orthogonal',
              marker_end: 'arrow'
            }
          }
        ]
      },
      context()
    )

    expect(result.isError).toBeUndefined()
    expect(result.output).toMatchObject({
      ok: true,
      designCanvasCommand: {
        operations: [
          { kind: 'add', element: expect.objectContaining({ type: 'rect', rx: 12, ry: 12, strokeDasharray: 'dashed' }) },
          {
            kind: 'add',
            element: expect.objectContaining({
              type: 'connector',
              fromElementId: 'node_a',
              toElementId: 'node_b',
              routing: 'orthogonal',
              markerEnd: 'arrow'
            })
          }
        ]
      }
    })
  })

  it('design_list_survey_symbols returns all 22 RailWise surveying symbols and supports category/search filtering', async () => {
    const registry = new CapabilityRegistry(buildDesignToolProviders().providers)
    const { tool } = registry.resolveTool('design_list_survey_symbols', context(), 'design')

    const all = await tool.execute({}, context())
    expect(all.isError).toBeUndefined()
    expect(all.output).toMatchObject({
      ok: true,
      totalCatalogCount: 22,
      count: 22
    })

    const monitoring = await tool.execute({ category: '变形监测点' }, context())
    expect(monitoring.output).toMatchObject({
      ok: true,
      count: 8
    })

    const filtered = await tool.execute({ search: '盾构' }, context())
    expect((filtered.output as { symbols: Array<{ id: string }> }).symbols.some((s) => s.id === 'shield-tunnel-section')).toBe(true)
  })

  it('design_insert_survey_symbol builds a scaled presetPaths command with survey metadata and callout label', async () => {
    const registry = new CapabilityRegistry(buildDesignToolProviders().providers)
    const { tool } = registry.resolveTool('design_insert_survey_symbol', context(), 'design')

    const result = await tool.execute(
      {
        document_id: 'design_1',
        page_id: 'page_1',
        expected_revision: 7,
        idempotency_key: 'insert-dbc-01',
        symbol_id: 'settlement-point',
        x: 320,
        y: 240,
        point_id: 'DBC-01',
        mileage: 'K12+350',
        north_m: 3451200.5,
        east_m: 512340.25,
        layer: 'MONITOR_CJ'
      },
      context()
    )

    expect(result.isError).toBeUndefined()
    expect(result.output).toMatchObject({
      ok: true,
      status: 'pending_canvas_apply',
      symbol: { id: 'settlement-point', code: 'CJ' },
      designCanvasCommand: {
        schema: 'workwise.design.command',
        version: 1,
        operations: [
          {
            kind: 'add',
            element: expect.objectContaining({
              type: 'preset',
              presetName: 'survey:settlement-point',
              x: 320,
              y: 240,
              surveyMeta: expect.objectContaining({
                symbolId: 'settlement-point',
                pointId: 'DBC-01',
                mileage: 'K12+350',
                northM: 3451200.5,
                eastM: 512340.25,
                layer: 'MONITOR_CJ'
              })
            })
          },
          {
            kind: 'add',
            element: expect.objectContaining({
              type: 'text',
              text: 'DBC-01 (K12+350)'
            })
          }
        ]
      }
    })
  })

  it('design_manage_pages validates add/duplicate/reorder/delete/resize actions and enforces active document context', async () => {
    const registry = new CapabilityRegistry(buildDesignToolProviders().providers)
    const { tool } = registry.resolveTool('design_manage_pages', context(), 'design')

    const addRes = await tool.execute(
      {
        document_id: 'design_1',
        expected_revision: 7,
        idempotency_key: 'page-add-1',
        action: 'add',
        name: '纵断面图',
        format: 'a4'
      },
      context()
    )
    expect(addRes.isError).toBeUndefined()
    expect(addRes.output).toMatchObject({
      ok: true,
      status: 'pending_page_action',
      designPageCommand: {
        schema: 'workwise.design.page_command',
        version: 1,
        action: 'add',
        name: '纵断面图',
        format: 'a4'
      }
    })

    const resizeRes = await tool.execute(
      {
        document_id: 'design_1',
        expected_revision: 7,
        idempotency_key: 'page-resize-1',
        action: 'resize',
        page_id: 'page_1',
        width: 1920,
        height: 1080
      },
      context()
    )
    expect(resizeRes.output).toMatchObject({
      ok: true,
      designPageCommand: {
        action: 'resize',
        pageId: 'page_1',
        width: 1920,
        height: 1080
      }
    })

    const staleRes = await tool.execute(
      {
        document_id: 'wrong_doc',
        expected_revision: 7,
        idempotency_key: 'page-stale',
        action: 'delete'
      },
      context()
    )
    expect(staleRes.isError).toBe(true)
  })
})
