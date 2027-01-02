import { z } from 'zod'
import type { CapabilityToolProvider } from './capability-registry.js'
import { LocalToolHost } from './local-tool-host.js'
import {
  CadApplyRequestV1,
  CadPlanRequestV1,
  CadSafeMcpEngine,
  CadSafeMcpError
} from '../../cad/cad-safe-mcp-engine.js'

const emptySchema = z.object({}).strict()
const rollbackSchema = z
  .object({
    undoGroupId: z.string().trim().min(1)
  })
  .strict()

function formatCadError(error: unknown): { error: string; code?: string } {
  if (error instanceof CadSafeMcpError) {
    return { error: error.message, code: error.code }
  }
  return { error: error instanceof Error ? error.message : String(error) }
}

export function buildCadToolProviders(getEngine: () => CadSafeMcpEngine): CapabilityToolProvider[] {
  const listNodesTool = LocalToolHost.defineTool({
    name: 'cad_list_standard_nodes',
    description:
      'List built-in standard rail/geotechnical monitoring CAD blocks (BM leveling benchmark, DBC surface settlement, CX inclinometer, ZL strut force gauge, SL shield convergence section, TB title block).',
    inputSchema: z.toJSONSchema(emptySchema),
    policy: 'auto',
    shouldAdvertiseInCatalog: () => true,
    execute: async () => ({
      output: { nodes: getEngine().listStandardNodes() }
    })
  })

  const planEditTool = LocalToolHost.defineTool({
    name: 'cad_plan_edit',
    description:
      'Stage a safe CAD edit plan from standard monitoring blocks/presets/entities. Generates a deterministic SVG preview, DXF R2010 payload (or Undo-bracketed Windows AutoCAD/ZWCAD COM script), an UndoGroup ID, and a single-use SHA-256 previewToken required before cad_apply_edit.',
    inputSchema: z.toJSONSchema(CadPlanRequestV1),
    policy: 'auto',
    shouldAdvertiseInCatalog: () => true,
    execute: async (rawArgs) => {
      try {
        const result = getEngine().planEdit(rawArgs)
        const { svgPreview: _svg, ...compact } = result
        return { output: { ...compact, hasSvgPreview: true } }
      } catch (error) {
        return { output: formatCadError(error), isError: true }
      }
    }
  })

  const applyEditTool = LocalToolHost.defineTool({
    name: 'cad_apply_edit',
    description:
      'Apply a staged CAD plan after validating its unexpired single-use previewToken and SHA-256 digest. Writes DXF (and optional Undo-bracketed Windows COM script) strictly within the authorized workspace and records an UndoGroup for rollback.',
    inputSchema: z.toJSONSchema(CadApplyRequestV1),
    policy: 'on-request',
    shouldAdvertiseInCatalog: () => true,
    execute: async (rawArgs) => {
      try {
        const result = getEngine().applyEdit(rawArgs)
        return {
          output: {
            ok: result.ok,
            undoGroup: result.undoGroup,
            writtenFilePath: result.writtenFilePath,
            writtenScriptPath: result.writtenScriptPath,
            dxfByteLength: Buffer.byteLength(result.dxfContent, 'utf8'),
            hasComScript: Boolean(result.comScriptContent),
            disclaimer: result.disclaimer
          }
        }
      } catch (error) {
        return { output: formatCadError(error), isError: true }
      }
    }
  })

  const listUndoGroupsTool = LocalToolHost.defineTool({
    name: 'cad_list_undo_groups',
    description: 'List applied/rolled-back RailWise Safe CAD UndoGroup audit records.',
    inputSchema: z.toJSONSchema(emptySchema),
    policy: 'auto',
    shouldAdvertiseInCatalog: () => true,
    execute: async () => ({
      output: { undoGroups: getEngine().listUndoGroups() }
    })
  })

  const rollbackTool = LocalToolHost.defineTool({
    name: 'cad_rollback_undo_group',
    description:
      'Roll back a previously applied RailWise Safe CAD UndoGroup, restoring the prior DXF file bytes or removing the newly created DXF/script files.',
    inputSchema: z.toJSONSchema(rollbackSchema),
    policy: 'on-request',
    shouldAdvertiseInCatalog: () => true,
    execute: async (rawArgs) => {
      try {
        const parsed = rollbackSchema.parse(rawArgs)
        const result = getEngine().rollbackUndoGroup(parsed.undoGroupId)
        return { output: result }
      } catch (error) {
        return { output: formatCadError(error), isError: true }
      }
    }
  })

  return [
    {
      id: 'railwise-cad',
      kind: 'built-in',
      enabled: true,
      available: true,
      tools: [listNodesTool, planEditTool, applyEditTool, listUndoGroupsTool, rollbackTool]
    }
  ]
}
