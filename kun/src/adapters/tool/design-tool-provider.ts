/**
 * Design 工作区 kun 工具 provider。
 *
 * 让 AI agent 能通过工具操作 Design 画布：
 * - design.apply_canvas_commands：向当前 Design 画板提交结构化操作
 * - design.export_pptx：导出 PPTX
 * - design.list_presets：列出可用预设形状
 *
 * 模式抄自 ppt-master-tool-provider（✅ 已核实其 provider/tool/host 结构）。
 * shouldAdvertise 基于 renderer 持久化的 guiDesign Turn 上下文，只对当前画板暴露。
 * 输出用 generatedFiles 格式（让 task 系统自动收 artifact）。
 */

import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type { CapabilityToolProvider } from './capability-registry.js'
import type { LocalTool } from './local-tool-host.js'
import { LocalToolHost } from './local-tool-host.js'
import {
  resolveWorkspacePath,
  withToolBoundary
} from './builtin-tool-utils.js'
import { guiPlanWorkspaceMatches } from '../../shared/gui-plan.js'

export const DESIGN_APPLY_CANVAS_COMMANDS_TOOL_NAME = 'design_apply_canvas_commands'
export const DESIGN_LIST_SURVEY_SYMBOLS_TOOL_NAME = 'design_list_survey_symbols'
export const DESIGN_INSERT_SURVEY_SYMBOL_TOOL_NAME = 'design_insert_survey_symbol'
export const DESIGN_MANAGE_PAGES_TOOL_NAME = 'design_manage_pages'

export type DesignToolProviderOptions = {
  /** git checkpoint 前置钩子（与 ppt-master 同款） */
  beforeMutation?: (input: { absolutePath: string; relativePath: string; workspaceRoot: string; threadId: string }) => Promise<void>
}

export type DesignToolProviderBuildResult = {
  providers: CapabilityToolProvider[]
  available: boolean
  reason?: string
}

export function buildDesignToolProviders(
  options: DesignToolProviderOptions = {}
): DesignToolProviderBuildResult {
  const provider: CapabilityToolProvider = {
    id: 'design',
    kind: 'skill',
    enabled: true,
    available: true,
    tools: [
      createDesignApplyCanvasCommandsTool(),
      createDesignListSurveySymbolsTool(),
      createDesignInsertSurveySymbolTool(),
      createDesignManagePagesTool(),
      createDesignExportTool(options),
      createDesignListPresetsTool()
    ]
  }
  return { providers: [provider], available: true }
}

// ---------------------------------------------------------------------------
// design.apply_canvas_commands
// ---------------------------------------------------------------------------

function createDesignApplyCanvasCommandsTool(): LocalTool {
  return LocalToolHost.defineTool({
    name: DESIGN_APPLY_CANVAS_COMMANDS_TOOL_NAME,
    description:
      'Apply one atomic batch of structured operations to the currently open RailWise AI Design canvas. ' +
      'Use this instead of writing SVG or HTML files. The renderer validates the active document, page, ' +
      'workspace and revision before changing the canvas. Supported operations are add, update, remove, ' +
      'group and ungroup.',
    toolKind: 'tool_call',
    inputSchema: {
      type: 'object',
      properties: {
        document_id: {
          type: 'string',
          description: 'Active Design document id supplied in the user context.'
        },
        page_id: {
          type: 'string',
          description: 'Active Design page id supplied in the user context.'
        },
        expected_revision: {
          type: 'integer',
          minimum: 0,
          description: 'Exact active document revision supplied in the user context.'
        },
        idempotency_key: {
          type: 'string',
          description: 'Unique key for this operation batch. Reusing it is a no-op.'
        },
        operations: {
          type: 'array',
          minItems: 1,
          maxItems: 64,
          description:
            'Atomic canvas operations. add.element may omit id, rotation and z_index; safe defaults are assigned.',
          items: {
            type: 'object',
            properties: {
              kind: {
                type: 'string',
                enum: ['add', 'update', 'remove', 'group', 'ungroup']
              },
              element: {
                type: 'object',
                description:
                  'For add: rect, ellipse, line, path, text, preset or image with x/y/w/h. Put fill, stroke and stroke_width directly on the element (or inside style). Colors may be 0D9488 or #0D9488; use "none" for no fill. For paths use path_data or path. For preset use preset_name. For image use image_asset_id.',
                properties: {
                  id: { type: 'string' },
                  type: {
                    type: 'string',
                    enum: ['rect', 'ellipse', 'line', 'path', 'text', 'preset', 'image', 'connector']
                  },
                  x: { type: 'number' },
                  y: { type: 'number' },
                  w: { type: 'number' },
                  h: { type: 'number' },
                  rotation: { type: 'number' },
                  rx: { type: 'number' },
                  ry: { type: 'number' },
                  z_index: { type: 'integer' },
                  name: { type: 'string' },
                  fill: { type: 'string' },
                  stroke: { type: 'string' },
                  stroke_width: { type: 'number' },
                  stroke_dasharray: { type: 'string' },
                  marker_start: {
                    type: 'string',
                    enum: ['none', 'arrow', 'open-arrow', 'dot', 'dimension-tick']
                  },
                  marker_end: {
                    type: 'string',
                    enum: ['none', 'arrow', 'open-arrow', 'dot', 'dimension-tick']
                  },
                  from_element_id: { type: 'string' },
                  to_element_id: { type: 'string' },
                  from_anchor: {
                    type: 'string',
                    enum: ['auto', 'top', 'right', 'bottom', 'left', 'center']
                  },
                  to_anchor: {
                    type: 'string',
                    enum: ['auto', 'top', 'right', 'bottom', 'left', 'center']
                  },
                  routing: {
                    type: 'string',
                    enum: ['straight', 'orthogonal', 'curved']
                  },
                  stroke_linecap: {
                    type: 'string',
                    enum: ['butt', 'round', 'square']
                  },
                  stroke_linejoin: {
                    type: 'string',
                    enum: ['miter', 'round', 'bevel']
                  },
                  opacity: { type: 'number' },
                  text: { type: 'string' },
                  font_size: { type: 'number' },
                  font_family: { type: 'string' },
                  font_weight: { type: 'string' },
                  letter_spacing: { type: 'number' },
                  line_height: { type: 'number' },
                  text_align: {
                    type: 'string',
                    enum: ['left', 'center', 'right']
                  },
                  path_data: { type: 'string' },
                  path: { type: 'string' },
                  preset_name: { type: 'string' },
                  image_asset_id: { type: 'string' },
                  style: {
                    type: 'object',
                    description: 'Optional SVG-like paint object. Prefer top-level paint fields.',
                    properties: {
                      fill: { type: 'string' },
                      stroke: { type: 'string' },
                      strokeWidth: { type: 'number' },
                      stroke_width: { type: 'number' },
                      strokeLinecap: {
                        type: 'string',
                        enum: ['butt', 'round', 'square']
                      },
                      strokeLinejoin: {
                        type: 'string',
                        enum: ['miter', 'round', 'bevel']
                      },
                      opacity: { type: 'number' }
                    },
                    additionalProperties: true
                  }
                },
                required: ['type', 'x', 'y', 'w', 'h'],
                additionalProperties: false
              },
              element_id: { type: 'string' },
              patch: {
                type: 'object',
                description: 'Editable fields. Paint may be top-level or inside style.',
                additionalProperties: true
              },
              element_ids: {
                type: 'array',
                items: { type: 'string' },
                maxItems: 64
              },
              group_ids: {
                type: 'array',
                items: { type: 'string' },
                maxItems: 64
              },
              name: { type: 'string' }
            },
            required: ['kind'],
            additionalProperties: false
          }
        }
      },
      required: ['document_id', 'page_id', 'expected_revision', 'idempotency_key', 'operations'],
      additionalProperties: false
    },
    policy: 'auto',
    // The renderer grants this capability through persisted per-turn metadata.
    // Skill activation alone must never expose a live canvas mutation tool.
    shouldAdvertise: (context) => Boolean(context.guiDesign),
    execute: async (args, context) => withToolBoundary(async () => {
      const documentId = requiredIdentifier(args.document_id, 'document_id')
      const pageId = requiredIdentifier(args.page_id, 'page_id')
      const expectedRevision = boundedInteger(args.expected_revision, 'expected_revision', 0, 1_000_000_000)
      const idempotencyKey = requiredIdentifier(args.idempotency_key, 'idempotency_key', 160)
      const operations = normalizeCanvasOperations(args.operations)
      const activeDesign = context.guiDesign
      if (!activeDesign) {
        throw new Error('invalid_context: active Design canvas permission is unavailable')
      }
      if (
        activeDesign.documentId !== documentId ||
        activeDesign.pageId !== pageId ||
        activeDesign.expectedRevision !== expectedRevision
      ) {
        throw new Error('stale_request: Design canvas context no longer matches the active document')
      }
      const workspaceRoot = typeof context.workspace === 'string' ? context.workspace : ''
      if (!workspaceRoot) throw new Error('invalid_context: active workspace is unavailable')
      if (!guiPlanWorkspaceMatches(workspaceRoot, activeDesign.workspaceRoot)) {
        throw new Error('unsafe_path: Design canvas workspace does not match the active thread')
      }

      return {
        output: {
          ok: true,
          status: 'pending_canvas_apply',
          message:
            `Validated and queued ${operations.length} Design canvas operation(s). ` +
            'The normalized operations below are the accepted result; do not call this tool again for the same user request.',
          designCanvasCommand: {
            schema: 'workwise.design.command',
            version: 1,
            idempotencyKey,
            workspaceRoot,
            documentId,
            pageId,
            expectedRevision,
            operations
          }
        }
      }
    })
  })
}

// ---------------------------------------------------------------------------
// design.export_pptx
// ---------------------------------------------------------------------------

function createDesignExportTool(options: DesignToolProviderOptions): LocalTool {
  return LocalToolHost.defineTool({
    name: 'design_export_pptx',
    description:
      'Export a Design workspace SVG file (or a directory of SVG files) as a native editable PPTX. ' +
      'Uses PPT Master svg_to_pptx.py to convert SVG elements to DrawingML shapes. ' +
      'Use when the user asks to export their design as PowerPoint.',
    toolKind: 'file_change',
    inputSchema: {
      type: 'object',
      properties: {
        source_path: {
          type: 'string',
          description: 'Workspace-relative path to a .svg file or a directory containing .svg files.'
        },
        output_path: {
          type: 'string',
          description: 'Workspace-relative path for the output .pptx file. Optional.'
        }
      },
      required: ['source_path'],
      additionalProperties: false
    },
    policy: 'auto',
    shouldAdvertise: (ctx: { activeSkillIds?: readonly string[] }) => ctx.activeSkillIds?.includes('design') === true,
    execute: async (args: Record<string, unknown>, context: Record<string, unknown>) => withToolBoundary(async () => {
      const sourceResolved = await resolveWorkspacePath(args.source_path as string, context as any)
      if (!sourceResolved || !existsSync(sourceResolved.absolutePath)) {
        throw new Error('invalid_input: source_path does not exist')
      }
      const sourcePath = sourceResolved.absolutePath

      const outputName = (args.output_path as string) ?? (args.source_path as string).replace(/\.(svg|\/)$/, '') + '.pptx'
      const outputResolved = await resolveWorkspacePath(outputName, context as any)
      if (!outputResolved) throw new Error('invalid_input: output_path is required')
      const outputPath = outputResolved.absolutePath

      if (options.beforeMutation) {
        await options.beforeMutation({
          absolutePath: outputResolved.absolutePath,
          relativePath: outputResolved.relativePath,
          workspaceRoot: outputResolved.workspaceRoot,
          threadId: (context as any).threadId
        })
      }

      // 调用 exportDesignToPptx（通过临时项目目录 + svg_to_pptx.py）
      // 这里复用 main 进程的 design-export-service 逻辑
      // 但 kun 在自己的进程里，需要独立调用
      const { exportDesignSvgToPptx } = await import('./design-export-runner.js')
      await exportDesignSvgToPptx(sourcePath, outputPath, outputResolved.workspaceRoot)

      const { stat } = await import('node:fs/promises')
      const statResult = await stat(outputPath)
      if (!statResult.isFile() || statResult.size === 0) {
        throw new Error('design_export_failed: output file is empty or missing')
      }

      return {
        output: {
          ok: true,
          format: 'pptx',
          generatedFiles: [{
            name: outputResolved.relativePath.split(/[\\/]/).pop() ?? 'export.pptx',
            path: outputResolved.relativePath,
            relativePath: outputResolved.relativePath,
            absolutePath: outputResolved.absolutePath,
            mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
            byteSize: statResult.size
          }]
        }
      }
    })
  })
}

// ---------------------------------------------------------------------------
// design.list_presets（只读，不需要 git checkpoint）
// ---------------------------------------------------------------------------

function createDesignListPresetsTool(): LocalTool {
  return LocalToolHost.defineTool({
    name: 'design_list_presets',
    description:
      'List all available DrawingML preset shape names (187 presets like rightArrow, star5, etc.). ' +
      'Use when the user wants to know what shapes are available for their design.',
    toolKind: 'tool_call',
    inputSchema: {
      type: 'object',
      properties: {
        search: {
          type: 'string',
          description: 'Optional substring to filter shape names.'
        }
      },
      additionalProperties: false
    },
    policy: 'auto',
    shouldAdvertise: (ctx: { activeSkillIds?: readonly string[] }) => ctx.activeSkillIds?.includes('design') === true,
    execute: async (args: Record<string, unknown>) => withToolBoundary(async () => {
      const { listPresetShapes } = await import('./design-preset-runner.js')
      let shapes = await listPresetShapes()
      const search = args.search as string | undefined
      if (search) {
        shapes = shapes.filter((name) => name.toLowerCase().includes(search.toLowerCase()))
      }
      return {
        output: {
          ok: true,
          count: shapes.length,
          shapes: shapes.slice(0, 50) // 限制输出长度
        }
      }
    })
  })
}

// ---------------------------------------------------------------------------
// 辅助
// ---------------------------------------------------------------------------

type CanvasOperation =
  | { kind: 'add'; element: Record<string, unknown> }
  | { kind: 'update'; elementId: string; patch: Record<string, unknown> }
  | { kind: 'remove'; elementIds: string[] }
  | { kind: 'group'; elementIds: string[]; name?: string }
  | { kind: 'ungroup'; groupIds: string[] }

function recordOf(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`invalid_input: ${field} must be an object`)
  }
  return value as Record<string, unknown>
}

function requiredIdentifier(value: unknown, field: string, maxLength = 200): string {
  if (
    typeof value !== 'string' ||
    !/^[A-Za-z0-9._:-]+$/.test(value) ||
    value.length > maxLength
  ) {
    throw new Error(`invalid_input: ${field} is invalid`)
  }
  return value
}

function boundedInteger(
  value: unknown,
  field: string,
  minimum: number,
  maximum: number
): number {
  const number = Number(value)
  if (!Number.isInteger(number) || number < minimum || number > maximum) {
    throw new Error(`invalid_input: ${field} must be an integer between ${minimum} and ${maximum}`)
  }
  return number
}

function boundedNumber(
  value: unknown,
  field: string,
  minimum: number,
  maximum: number,
  fallback?: number
): number {
  if (value === undefined && fallback !== undefined) return fallback
  const number = Number(value)
  if (!Number.isFinite(number) || number < minimum || number > maximum) {
    throw new Error(`invalid_input: ${field} must be between ${minimum} and ${maximum}`)
  }
  return number
}

function optionalText(value: unknown, field: string, maxLength: number): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length > maxLength) {
    throw new Error(`invalid_input: ${field} is invalid`)
  }
  return value
}

function optionalColor(value: unknown, field: string): string | null | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') {
    throw new Error(`invalid_input: ${field} must be a 6-digit hex color or "none"`)
  }
  const normalized = value.trim()
  if (normalized.toLowerCase() === 'none') return null
  const withoutHash = normalized.startsWith('#') ? normalized.slice(1) : normalized
  if (!/^[0-9A-Fa-f]{6}$/.test(withoutHash)) {
    throw new Error(`invalid_input: ${field} must be a 6-digit hex color or "none"`)
  }
  return withoutHash.toUpperCase()
}

function identifierArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 64) {
    throw new Error(`invalid_input: ${field} must contain 1-64 ids`)
  }
  return [...new Set(value.map((item) => requiredIdentifier(item, field)))]
}

function normalizeElement(value: unknown): Record<string, unknown> {
  const element = recordOf(value, 'element')
  const allowed = new Set([
    'id', 'type', 'x', 'y', 'w', 'h', 'rotation', 'rx', 'ry', 'z_index', 'zIndex', 'name',
    'fill', 'stroke', 'stroke_width', 'strokeWidth', 'stroke_dasharray', 'strokeDasharray',
    'marker_start', 'markerStart', 'marker_end', 'markerEnd',
    'from_element_id', 'fromElementId', 'to_element_id', 'toElementId',
    'from_anchor', 'fromAnchor', 'to_anchor', 'toAnchor', 'routing',
    'opacity', 'style',
    'stroke_linecap', 'strokeLinecap', 'stroke_linejoin', 'strokeLinejoin',
    'text', 'font_size', 'fontSize', 'font_family', 'fontFamily',
    'font_weight', 'fontWeight', 'letter_spacing', 'letterSpacing',
    'line_height', 'lineHeight', 'text_align', 'textAlign',
    'path', 'path_data', 'pathData',
    'preset_name', 'presetName', 'image_asset_id', 'imageAssetId'
  ])
  for (const key of Object.keys(element)) {
    if (!allowed.has(key)) throw new Error(`invalid_input: element.${key} is not supported`)
  }
  const style = element.style === undefined ? {} : recordOf(element.style, 'element.style')
  const type = element.type
  if (!['rect', 'ellipse', 'line', 'path', 'text', 'preset', 'image', 'connector'].includes(String(type))) {
    throw new Error('invalid_input: add.element.type must be rect, ellipse, line, path, text, preset, image or connector')
  }
  const normalized: Record<string, unknown> = {
    id: element.id === undefined
      ? `el_agent_${randomUUID().replaceAll('-', '')}`
      : requiredIdentifier(element.id, 'element.id'),
    type,
    x: boundedNumber(element.x, 'element.x', -100_000, 100_000),
    y: boundedNumber(element.y, 'element.y', -100_000, 100_000),
    w: boundedNumber(element.w, 'element.w', type === 'line' || type === 'connector' ? -100_000 : 1, 100_000),
    h: boundedNumber(element.h, 'element.h', type === 'line' || type === 'connector' ? -100_000 : 1, 100_000),
    rotation: boundedNumber(element.rotation, 'element.rotation', -3600, 3600, 0),
    zIndex: boundedInteger(element.z_index ?? element.zIndex ?? 0, 'element.z_index', 0, 1_000_000)
  }
  if (element.rx !== undefined) normalized.rx = boundedNumber(element.rx, 'element.rx', 0, 10_000)
  if (element.ry !== undefined) normalized.ry = boundedNumber(element.ry, 'element.ry', 0, 10_000)
  const strokeDasharray = element.stroke_dasharray ?? element.strokeDasharray ?? style.strokeDasharray
  if (strokeDasharray !== undefined) {
    normalized.strokeDasharray = optionalText(strokeDasharray, 'element.stroke_dasharray', 64)
  }
  const markerStart = element.marker_start ?? element.markerStart
  if (markerStart !== undefined) {
    if (!['none', 'arrow', 'open-arrow', 'dot', 'dimension-tick'].includes(String(markerStart))) {
      throw new Error('invalid_input: element.marker_start is invalid')
    }
    normalized.markerStart = markerStart
  }
  const markerEnd = element.marker_end ?? element.markerEnd
  if (markerEnd !== undefined) {
    if (!['none', 'arrow', 'open-arrow', 'dot', 'dimension-tick'].includes(String(markerEnd))) {
      throw new Error('invalid_input: element.marker_end is invalid')
    }
    normalized.markerEnd = markerEnd
  }
  if (type === 'connector') {
    const fromId = element.from_element_id ?? element.fromElementId
    const toId = element.to_element_id ?? element.toElementId
    if (fromId !== undefined) normalized.fromElementId = requiredIdentifier(fromId, 'element.from_element_id')
    if (toId !== undefined) normalized.toElementId = requiredIdentifier(toId, 'element.to_element_id')
    const fromAnchor = element.from_anchor ?? element.fromAnchor
    const toAnchor = element.to_anchor ?? element.toAnchor
    if (fromAnchor !== undefined) {
      if (!['auto', 'top', 'right', 'bottom', 'left', 'center'].includes(String(fromAnchor))) {
        throw new Error('invalid_input: element.from_anchor is invalid')
      }
      normalized.fromAnchor = fromAnchor
    }
    if (toAnchor !== undefined) {
      if (!['auto', 'top', 'right', 'bottom', 'left', 'center'].includes(String(toAnchor))) {
        throw new Error('invalid_input: element.to_anchor is invalid')
      }
      normalized.toAnchor = toAnchor
    }
    const routing = element.routing ?? 'orthogonal'
    if (!['straight', 'orthogonal', 'curved'].includes(String(routing))) {
      throw new Error('invalid_input: element.routing is invalid')
    }
    normalized.routing = routing
    if (!normalized.markerEnd) normalized.markerEnd = 'arrow'
  }
  const fill = optionalColor(element.fill ?? style.fill, 'element.fill')
  const stroke = optionalColor(element.stroke ?? style.stroke, 'element.stroke')
  const name = optionalText(element.name, 'element.name', 200)
  if (type === 'line' || type === 'connector') {
    normalized.stroke = stroke ?? '1E3A5F'
    if (type === 'line' && !stroke) normalized.stroke = '1A1A2E'
  } else if (type === 'path') {
    if (fill !== null && fill !== undefined) normalized.fill = fill
    if (stroke !== null && stroke !== undefined) normalized.stroke = stroke
    if (fill === undefined && stroke === undefined) normalized.stroke = 'C41E3A'
  } else {
    if (fill !== null) {
      normalized.fill = fill ?? (
        type === 'ellipse' ? '4A90D9'
          : type === 'text' ? '1A1A2E'
            : '1E3A5F'
      )
    }
    if (stroke !== null && stroke !== undefined) normalized.stroke = stroke
  }
  if (name) normalized.name = name
  const strokeLinecap =
    element.stroke_linecap ?? element.strokeLinecap ?? style.stroke_linecap ?? style.strokeLinecap
  if (strokeLinecap !== undefined) {
    if (!['butt', 'round', 'square'].includes(String(strokeLinecap))) {
      throw new Error('invalid_input: element.stroke_linecap is invalid')
    }
    normalized.strokeLinecap = strokeLinecap
  }
  const strokeLinejoin =
    element.stroke_linejoin ?? element.strokeLinejoin ?? style.stroke_linejoin ?? style.strokeLinejoin
  if (strokeLinejoin !== undefined) {
    if (!['miter', 'round', 'bevel'].includes(String(strokeLinejoin))) {
      throw new Error('invalid_input: element.stroke_linejoin is invalid')
    }
    normalized.strokeLinejoin = strokeLinejoin
  }
  if (
    element.stroke_width !== undefined ||
    element.strokeWidth !== undefined ||
    style.stroke_width !== undefined ||
    style.strokeWidth !== undefined ||
    type === 'line' ||
    (type === 'path' && normalized.stroke !== undefined)
  ) {
    normalized.strokeWidth = boundedNumber(
      element.stroke_width ?? element.strokeWidth ?? style.stroke_width ?? style.strokeWidth,
      'element.stroke_width',
      0,
      100,
      type === 'line' || type === 'path' ? 2 : undefined
    )
  }
  if (element.opacity !== undefined || style.opacity !== undefined) {
    normalized.opacity = boundedNumber(
      element.opacity ?? style.opacity,
      'element.opacity',
      0,
      1
    )
  }
  if (type === 'text') {
    normalized.text = optionalText(element.text, 'element.text', 20_000) ?? 'Text'
    normalized.fontSize = boundedNumber(
      element.font_size ?? element.fontSize,
      'element.font_size',
      1,
      1000,
      32
    )
    normalized.fontFamily =
      optionalText(element.font_family ?? element.fontFamily, 'element.font_family', 200) ??
      'system-ui'
    normalized.fontWeight =
      optionalText(element.font_weight ?? element.fontWeight, 'element.font_weight', 40) ??
      '400'
    const align = element.text_align ?? element.textAlign ?? 'left'
    if (!['left', 'center', 'right'].includes(String(align))) {
      throw new Error('invalid_input: element.text_align is invalid')
    }
    normalized.textAlign = align
    if (element.letter_spacing !== undefined || element.letterSpacing !== undefined) {
      normalized.letterSpacing = boundedNumber(
        element.letter_spacing ?? element.letterSpacing,
        'element.letter_spacing',
        -20,
        100
      )
    }
    if (element.line_height !== undefined || element.lineHeight !== undefined) {
      normalized.lineHeight = boundedNumber(
        element.line_height ?? element.lineHeight,
        'element.line_height',
        0.5,
        5
      )
    }
  }
  if (type === 'path') {
    const pathData = optionalText(
      element.path_data ?? element.pathData ?? element.path,
      'element.path_data',
      100_000
    )
    if (!pathData || /[<>{};]/.test(pathData)) {
      throw new Error('invalid_input: element.path_data is invalid')
    }
    normalized.pathData = pathData
  }
  if (type === 'preset') {
    const presetName = requiredIdentifier(
      element.preset_name ?? element.presetName,
      'element.preset_name',
      120
    )
    normalized.presetName = presetName
  }
  if (type === 'image') {
    const imageAssetId = requiredIdentifier(
      element.image_asset_id ?? element.imageAssetId,
      'element.image_asset_id',
      160
    )
    normalized.imageAssetId = imageAssetId
    delete normalized.fill
  }
  return normalized
}

function normalizePatch(value: unknown): Record<string, unknown> {
  const originalPatch = recordOf(value, 'patch')
  const style = originalPatch.style === undefined
    ? {}
    : recordOf(originalPatch.style, 'patch.style')
  const patch: Record<string, unknown> = {
    ...originalPatch,
    ...(originalPatch.fill === undefined && style.fill !== undefined ? { fill: style.fill } : {}),
    ...(originalPatch.stroke === undefined && style.stroke !== undefined ? { stroke: style.stroke } : {}),
    ...(originalPatch.stroke_width === undefined &&
      originalPatch.strokeWidth === undefined &&
      (style.stroke_width !== undefined || style.strokeWidth !== undefined)
      ? { strokeWidth: style.stroke_width ?? style.strokeWidth }
      : {}),
    ...(originalPatch.opacity === undefined && style.opacity !== undefined
      ? { opacity: style.opacity }
      : {}),
    ...(originalPatch.stroke_linecap === undefined &&
      originalPatch.strokeLinecap === undefined &&
      (style.stroke_linecap !== undefined || style.strokeLinecap !== undefined)
      ? { strokeLinecap: style.stroke_linecap ?? style.strokeLinecap }
      : {}),
    ...(originalPatch.stroke_linejoin === undefined &&
      originalPatch.strokeLinejoin === undefined &&
      (style.stroke_linejoin !== undefined || style.strokeLinejoin !== undefined)
      ? { strokeLinejoin: style.stroke_linejoin ?? style.strokeLinejoin }
      : {})
  }
  delete patch.style
  const allowed = new Set([
    'x', 'y', 'w', 'h', 'rotation', 'rx', 'ry', 'fill', 'stroke', 'stroke_width', 'strokeWidth',
    'stroke_dasharray', 'strokeDasharray', 'marker_start', 'markerStart', 'marker_end', 'markerEnd',
    'from_element_id', 'fromElementId', 'to_element_id', 'toElementId',
    'from_anchor', 'fromAnchor', 'to_anchor', 'toAnchor', 'routing',
    'stroke_linecap', 'strokeLinecap', 'stroke_linejoin', 'strokeLinejoin',
    'opacity', 'text', 'font_size', 'fontSize', 'font_family', 'fontFamily',
    'font_weight', 'fontWeight', 'letter_spacing', 'letterSpacing',
    'line_height', 'lineHeight', 'text_align', 'textAlign', 'path', 'path_data', 'pathData',
    'preset_name', 'presetName', 'image_asset_id', 'imageAssetId',
    'name', 'locked', 'hidden', 'z_index', 'zIndex'
  ])
  for (const key of Object.keys(patch)) {
    if (!allowed.has(key)) throw new Error(`invalid_input: patch.${key} is not editable`)
  }
  const hasPath = patch.path !== undefined || patch.path_data !== undefined || patch.pathData !== undefined
  const hasPreset = patch.preset_name !== undefined || patch.presetName !== undefined
  const hasImage = patch.image_asset_id !== undefined || patch.imageAssetId !== undefined
  const probe = normalizeElement({
    id: 'el_probe',
    type: hasPath ? 'path' : hasPreset ? 'preset' : hasImage ? 'image' : 'text',
    x: patch.x ?? 0,
    y: patch.y ?? 0,
    w: patch.w ?? 1,
    h: patch.h ?? 1,
    rotation: patch.rotation ?? 0,
    zIndex: patch.z_index ?? patch.zIndex ?? 0,
    ...(hasPath
      ? { pathData: patch.path_data ?? patch.pathData ?? patch.path }
      : hasPreset
        ? { presetName: patch.preset_name ?? patch.presetName }
        : hasImage
          ? { imageAssetId: patch.image_asset_id ?? patch.imageAssetId }
          : { text: patch.text ?? '', fontSize: patch.font_size ?? patch.fontSize ?? 32 }),
    ...patch
  })
  const normalized: Record<string, unknown> = {}
  for (const [key, original] of Object.entries(patch)) {
    const camelKey =
      key === 'stroke_width' ? 'strokeWidth'
        : key === 'stroke_dasharray' ? 'strokeDasharray'
          : key === 'marker_start' ? 'markerStart'
            : key === 'marker_end' ? 'markerEnd'
              : key === 'from_element_id' ? 'fromElementId'
                : key === 'to_element_id' ? 'toElementId'
                  : key === 'from_anchor' ? 'fromAnchor'
                    : key === 'to_anchor' ? 'toAnchor'
                      : key === 'font_size' ? 'fontSize'
                        : key === 'font_family' ? 'fontFamily'
                          : key === 'font_weight' ? 'fontWeight'
                            : key === 'letter_spacing' ? 'letterSpacing'
                              : key === 'line_height' ? 'lineHeight'
                                : key === 'text_align' ? 'textAlign'
                                  : key === 'path_data' ? 'pathData'
                                    : key === 'path' ? 'pathData'
                                      : key === 'preset_name' ? 'presetName'
                                        : key === 'image_asset_id' ? 'imageAssetId'
                                          : key === 'stroke_linecap' ? 'strokeLinecap'
                                            : key === 'stroke_linejoin' ? 'strokeLinejoin'
                                              : key === 'z_index' ? 'zIndex'
                                                : key
    if (camelKey === 'fill' || camelKey === 'stroke') {
      normalized[camelKey] = optionalColor(original, `patch.${camelKey}`)
    } else {
      normalized[camelKey] = probe[camelKey] ?? original
    }
  }
  return normalized
}

function normalizeCanvasOperations(value: unknown): CanvasOperation[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 64) {
    throw new Error('invalid_input: operations must contain 1-64 entries')
  }
  return value.map((entry, index) => {
    const operation = recordOf(entry, `operations[${index}]`)
    switch (operation.kind) {
      case 'add':
        return { kind: 'add', element: normalizeElement(operation.element) }
      case 'update':
        return {
          kind: 'update',
          elementId: requiredIdentifier(operation.element_id, `operations[${index}].element_id`),
          patch: normalizePatch(operation.patch)
        }
      case 'remove':
        return {
          kind: 'remove',
          elementIds: identifierArray(operation.element_ids, `operations[${index}].element_ids`)
        }
      case 'group': {
        const name = optionalText(operation.name, `operations[${index}].name`, 200)
        return {
          kind: 'group',
          elementIds: identifierArray(operation.element_ids, `operations[${index}].element_ids`),
          ...(name ? { name } : {})
        }
      }
      case 'ungroup':
        return {
          kind: 'ungroup',
          groupIds: identifierArray(operation.group_ids, `operations[${index}].group_ids`)
        }
      default:
        throw new Error(`invalid_input: operations[${index}].kind is invalid`)
    }
  })
}

// ---------------------------------------------------------------------------
// RailWise 22 种专业测绘/监测矢量符号与工程图框目录（与 src/shared/survey-design-symbols.ts 对齐）
// ---------------------------------------------------------------------------

type MirroredSurveySymbolPath = {
  d: string
  fill?: string | null
  stroke?: string | null
  strokeWidth?: number
  opacity?: number
}

export type MirroredSurveySymbol = {
  id: string
  code: string
  nameZh: string
  nameEn: string
  category: '控制网标志' | '变形监测点' | '轨交结构断面' | '制图要素'
  defaultWidth: number
  defaultHeight: number
  defaultFill: string
  defaultStroke: string
  keywords: readonly string[]
  paths: readonly MirroredSurveySymbolPath[]
}

const CIRCLE_PATH = (cx: number, cy: number, r: number): string =>
  `M ${cx - r} ${cy} A ${r} ${r} 0 1 0 ${cx + r} ${cy} A ${r} ${r} 0 1 0 ${cx - r} ${cy} Z`

export const RAILWISE_SURVEY_SYMBOLS_CATALOG: readonly MirroredSurveySymbol[] = [
  // 控制网标志 (7)
  {
    id: 'cp0-gnss',
    code: 'CP0',
    nameZh: 'CP0/GNSS 卫星控制点',
    nameEn: 'CP0 / GNSS Satellite Control Point',
    category: '控制网标志',
    defaultWidth: 56,
    defaultHeight: 56,
    defaultFill: '1D4ED8',
    defaultStroke: '1D4ED8',
    keywords: ['cp0', 'gnss', 'gps', '卫星', '控制点', '框架控制网'],
    paths: [
      { d: 'M 14 14 L 86 14 L 86 86 L 14 86 Z', fill: 'EFF6FF', stroke: '1D4ED8', strokeWidth: 4.5 },
      { d: CIRCLE_PATH(50, 50, 22), fill: null, stroke: '1D4ED8', strokeWidth: 4 },
      { d: 'M 50 18 L 50 36 M 50 64 L 50 82 M 18 50 L 36 50 M 64 50 L 82 50', fill: null, stroke: '1D4ED8', strokeWidth: 3.5 },
      { d: CIRCLE_PATH(50, 50, 6), fill: '1D4ED8', stroke: null },
      { d: 'M 66 26 A 14 14 0 0 1 74 34 M 72 20 A 22 22 0 0 1 80 28', fill: null, stroke: '0284C7', strokeWidth: 3 }
    ]
  },
  {
    id: 'cpi-triangulation',
    code: 'CPI',
    nameZh: 'CPI/三角控制点（双三角）',
    nameEn: 'CPI Triangulation Monument (Double Triangle)',
    category: '控制网标志',
    defaultWidth: 56,
    defaultHeight: 56,
    defaultFill: 'DC2626',
    defaultStroke: 'DC2626',
    keywords: ['cpi', '三角点', '三角控制点', '基础控制网', '双三角'],
    paths: [
      { d: 'M 50 10 L 90 82 L 10 82 Z', fill: 'FEF2F2', stroke: 'DC2626', strokeWidth: 4.5 },
      { d: 'M 50 28 L 75 73 L 25 73 Z', fill: null, stroke: 'DC2626', strokeWidth: 3.8 },
      { d: CIRCLE_PATH(50, 58, 5.5), fill: 'DC2626', stroke: null }
    ]
  },
  {
    id: 'cpii-traverse',
    code: 'CPII',
    nameZh: 'CPII/精密导线点',
    nameEn: 'CPII Precision Traverse Point',
    category: '控制网标志',
    defaultWidth: 52,
    defaultHeight: 52,
    defaultFill: '0F766E',
    defaultStroke: '0F766E',
    keywords: ['cpii', '导线点', '精密导线', '线路控制网'],
    paths: [
      { d: CIRCLE_PATH(50, 50, 32), fill: 'F0FDFA', stroke: '0F766E', strokeWidth: 4.5 },
      { d: CIRCLE_PATH(50, 50, 16), fill: null, stroke: '0F766E', strokeWidth: 3.5 },
      { d: 'M 50 8 L 50 22 M 50 78 L 50 92 M 8 50 L 22 50 M 78 50 L 92 50', fill: null, stroke: '0F766E', strokeWidth: 3.5 },
      { d: CIRCLE_PATH(50, 50, 5), fill: '0F766E', stroke: null }
    ]
  },
  {
    id: 'cpiii-prism',
    code: 'CPIII',
    nameZh: 'CPIII 强制对中棱镜标志',
    nameEn: 'CPIII Forced-Centering Prism Target',
    category: '控制网标志',
    defaultWidth: 52,
    defaultHeight: 52,
    defaultFill: '7C3AED',
    defaultStroke: '7C3AED',
    keywords: ['cpiii', '棱镜', '强制对中', '轨道控制网', 'prism'],
    paths: [
      { d: 'M 18 18 L 82 18 L 82 82 L 18 82 Z', fill: 'F5F3FF', stroke: '7C3AED', strokeWidth: 4 },
      { d: 'M 50 22 L 78 50 L 50 78 L 22 50 Z', fill: 'EDE9FE', stroke: '7C3AED', strokeWidth: 4 },
      { d: 'M 50 22 L 50 78 M 22 50 L 78 50', fill: null, stroke: '7C3AED', strokeWidth: 2.5 },
      { d: CIRCLE_PATH(50, 50, 6.5), fill: '7C3AED', stroke: null }
    ]
  },
  {
    id: 'bm-benchmark',
    code: 'BM',
    nameZh: '水准基点 BM',
    nameEn: 'Leveling Benchmark BM',
    category: '控制网标志',
    defaultWidth: 52,
    defaultHeight: 52,
    defaultFill: 'B45309',
    defaultStroke: 'B45309',
    keywords: ['bm', '水准点', '水准基点', '高程控制', 'benchmark'],
    paths: [
      { d: 'M 14 78 L 86 78', fill: null, stroke: 'B45309', strokeWidth: 5.5 },
      { d: 'M 50 76 L 18 22 L 82 22 Z', fill: 'FFFBEB', stroke: 'B45309', strokeWidth: 4.5 },
      { d: CIRCLE_PATH(50, 44, 7), fill: 'B45309', stroke: null },
      { d: 'M 26 88 L 74 88', fill: null, stroke: 'B45309', strokeWidth: 3.5 }
    ]
  },
  {
    id: 'total-station',
    code: 'TS',
    nameZh: '全站仪设站点',
    nameEn: 'Total Station Setup Point',
    category: '控制网标志',
    defaultWidth: 58,
    defaultHeight: 58,
    defaultFill: '1E3A5F',
    defaultStroke: '1E3A5F',
    keywords: ['全站仪', '设站点', '测站', 'total station', '仪器'],
    paths: [
      { d: 'M 34 20 L 66 20 L 66 46 L 34 46 Z', fill: 'DBEAFE', stroke: '1E3A5F', strokeWidth: 4 },
      { d: CIRCLE_PATH(50, 33, 7), fill: '1E3A5F', stroke: null },
      { d: 'M 22 33 L 34 33 M 66 33 L 82 33', fill: null, stroke: '1E3A5F', strokeWidth: 4 },
      { d: 'M 30 52 L 70 52', fill: null, stroke: '1E3A5F', strokeWidth: 4.5 },
      { d: 'M 38 52 L 18 88 M 50 52 L 50 84 M 62 52 L 82 88', fill: null, stroke: '1E3A5F', strokeWidth: 4 },
      { d: CIRCLE_PATH(50, 88, 4.5), fill: 'DC2626', stroke: null }
    ]
  },
  {
    id: 'gyro-edge',
    code: 'GY',
    nameZh: '陀螺定向边标志',
    nameEn: 'Gyro Orientation Edge Marker',
    category: '控制网标志',
    defaultWidth: 76,
    defaultHeight: 48,
    defaultFill: '0369A1',
    defaultStroke: '0369A1',
    keywords: ['陀螺', '定向边', '方位角', 'gyro', '贯通测量'],
    paths: [
      { d: 'M 10 50 L 90 50', fill: null, stroke: '0369A1', strokeWidth: 5 },
      { d: 'M 10 50 L 24 38 L 24 62 Z', fill: '0369A1', stroke: null },
      { d: 'M 90 50 L 76 38 L 76 62 Z', fill: '0369A1', stroke: null },
      { d: CIRCLE_PATH(50, 50, 18), fill: 'F0F9FF', stroke: '0369A1', strokeWidth: 4 },
      { d: 'M 50 24 L 50 76 M 42 36 L 50 24 L 58 36', fill: null, stroke: 'DC2626', strokeWidth: 3.5 }
    ]
  },
  // 变形监测点 (8)
  {
    id: 'settlement-point',
    code: 'CJ',
    nameZh: '竖向沉降测点',
    nameEn: 'Vertical Settlement Monitoring Point',
    category: '变形监测点',
    defaultWidth: 48,
    defaultHeight: 48,
    defaultFill: 'DC2626',
    defaultStroke: 'DC2626',
    keywords: ['沉降', '竖向位移', '水准监测', 'settlement', 'cj', 'dbc'],
    paths: [
      { d: CIRCLE_PATH(50, 38, 22), fill: 'FEF2F2', stroke: 'DC2626', strokeWidth: 4.5 },
      { d: 'M 28 38 L 72 38 M 50 16 L 50 60', fill: null, stroke: 'DC2626', strokeWidth: 3.5 },
      { d: 'M 50 60 L 50 88 M 36 74 L 50 90 L 64 74', fill: null, stroke: 'DC2626', strokeWidth: 4.5 }
    ]
  },
  {
    id: 'horizontal-point',
    code: 'WY',
    nameZh: '水平位移测点',
    nameEn: 'Horizontal Displacement Point',
    category: '变形监测点',
    defaultWidth: 52,
    defaultHeight: 48,
    defaultFill: '2563EB',
    defaultStroke: '2563EB',
    keywords: ['水平位移', '位移监测', 'horizontal', 'wy', 'qs'],
    paths: [
      { d: CIRCLE_PATH(50, 50, 18), fill: 'EFF6FF', stroke: '2563EB', strokeWidth: 4.5 },
      { d: CIRCLE_PATH(50, 50, 5), fill: '2563EB', stroke: null },
      { d: 'M 10 50 L 32 50 M 68 50 L 90 50', fill: null, stroke: '2563EB', strokeWidth: 4.5 },
      { d: 'M 20 38 L 8 50 L 20 62 M 80 38 L 92 50 L 80 62', fill: null, stroke: '2563EB', strokeWidth: 4.5 }
    ]
  },
  {
    id: 'convergence-chord',
    code: 'SL',
    nameZh: '净空收敛测线',
    nameEn: 'Tunnel Convergence Chord Line',
    category: '变形监测点',
    defaultWidth: 84,
    defaultHeight: 44,
    defaultFill: '059669',
    defaultStroke: '059669',
    keywords: ['净空收敛', '收敛测线', '水平收敛', 'convergence', 'sl'],
    paths: [
      { d: 'M 18 50 L 82 50', fill: null, stroke: '059669', strokeWidth: 4 },
      { d: 'M 32 38 L 20 50 L 32 62 M 68 38 L 80 50 L 68 62', fill: null, stroke: '059669', strokeWidth: 4 },
      { d: CIRCLE_PATH(14, 50, 8), fill: 'ECFDF5', stroke: '059669', strokeWidth: 4 },
      { d: CIRCLE_PATH(86, 50, 8), fill: 'ECFDF5', stroke: '059669', strokeWidth: 4 }
    ]
  },
  {
    id: 'static-level',
    code: 'JL',
    nameZh: '静力水准仪',
    nameEn: 'Hydrostatic Leveling Sensor',
    category: '变形监测点',
    defaultWidth: 68,
    defaultHeight: 52,
    defaultFill: '0284C7',
    defaultStroke: '0284C7',
    keywords: ['静力水准', '自动沉降', '华桓', 'static level', 'jl'],
    paths: [
      { d: 'M 14 26 L 38 26 L 38 68 L 14 68 Z', fill: 'E0F2FE', stroke: '0284C7', strokeWidth: 4 },
      { d: 'M 62 26 L 86 26 L 86 68 L 62 68 Z', fill: 'E0F2FE', stroke: '0284C7', strokeWidth: 4 },
      { d: 'M 14 48 L 38 48 M 62 48 L 86 48', fill: null, stroke: '0369A1', strokeWidth: 3.5 },
      { d: 'M 26 68 L 26 82 L 74 82 L 74 68', fill: null, stroke: '0284C7', strokeWidth: 4.5 },
      { d: 'M 26 16 L 26 26 M 74 16 L 74 26', fill: null, stroke: '0284C7', strokeWidth: 4 }
    ]
  },
  {
    id: 'inclinometer',
    code: 'CX',
    nameZh: '深层测斜孔 CX',
    nameEn: 'Deep Inclinometer Borehole CX',
    category: '变形监测点',
    defaultWidth: 50,
    defaultHeight: 50,
    defaultFill: 'EA580C',
    defaultStroke: 'EA580C',
    keywords: ['测斜', '深层水平位移', '测斜管', 'inclinometer', 'cx'],
    paths: [
      { d: CIRCLE_PATH(50, 50, 34), fill: 'FFF7ED', stroke: 'EA580C', strokeWidth: 4.5 },
      { d: CIRCLE_PATH(50, 50, 22), fill: null, stroke: 'EA580C', strokeWidth: 3 },
      { d: 'M 45 14 L 55 14 L 55 28 L 45 28 Z', fill: 'EA580C', stroke: null },
      { d: 'M 45 72 L 55 72 L 55 86 L 45 86 Z', fill: 'EA580C', stroke: null },
      { d: 'M 14 45 L 28 45 L 28 55 L 14 55 Z', fill: 'EA580C', stroke: null },
      { d: 'M 72 45 L 86 45 L 86 55 L 72 55 Z', fill: 'EA580C', stroke: null },
      { d: CIRCLE_PATH(50, 50, 5), fill: 'EA580C', stroke: null }
    ]
  },
  {
    id: 'axial-force',
    code: 'ZL',
    nameZh: '支撑轴力计 ZL',
    nameEn: 'Strut Axial Force Gauge ZL',
    category: '变形监测点',
    defaultWidth: 68,
    defaultHeight: 46,
    defaultFill: '9333EA',
    defaultStroke: '9333EA',
    keywords: ['轴力', '支撑轴力', '内支撑', 'axial force', 'zl'],
    paths: [
      { d: 'M 8 34 L 92 34 M 8 66 L 92 66', fill: null, stroke: '9333EA', strokeWidth: 4 },
      { d: CIRCLE_PATH(50, 50, 16), fill: 'FAF5FF', stroke: '9333EA', strokeWidth: 4 },
      { d: 'M 12 50 L 32 50 M 22 42 L 32 50 L 22 58', fill: null, stroke: '9333EA', strokeWidth: 3.8 },
      { d: 'M 88 50 L 68 50 M 78 42 L 68 50 L 78 58', fill: null, stroke: '9333EA', strokeWidth: 3.8 }
    ]
  },
  {
    id: 'water-level',
    code: 'SW',
    nameZh: '地下水位观测孔 SW',
    nameEn: 'Groundwater Observation Well SW',
    category: '变形监测点',
    defaultWidth: 52,
    defaultHeight: 56,
    defaultFill: '0284C7',
    defaultStroke: '0284C7',
    keywords: ['水位', '地下水位', '降水', 'water level', 'sw'],
    paths: [
      { d: 'M 32 12 L 32 88 M 68 12 L 68 88', fill: null, stroke: '0284C7', strokeWidth: 4.5 },
      { d: 'M 22 12 L 78 12', fill: null, stroke: '0284C7', strokeWidth: 4.5 },
      { d: 'M 50 56 L 36 36 L 64 36 Z', fill: 'BAE6FD', stroke: '0284C7', strokeWidth: 3.8 },
      { d: 'M 24 62 L 76 62 M 34 72 L 66 72 M 42 82 L 58 82', fill: null, stroke: '0284C7', strokeWidth: 3.5 }
    ]
  },
  {
    id: 'crack-meter',
    code: 'LF',
    nameZh: '裂缝观测点 LF',
    nameEn: 'Structural Crack Meter LF',
    category: '变形监测点',
    defaultWidth: 56,
    defaultHeight: 56,
    defaultFill: 'BE123C',
    defaultStroke: 'BE123C',
    keywords: ['裂缝', '裂缝计', '结构裂缝', 'crack', 'lf'],
    paths: [
      { d: 'M 54 10 L 44 30 L 58 46 L 42 66 L 52 90', fill: null, stroke: 'BE123C', strokeWidth: 4.5 },
      { d: 'M 18 42 L 82 42 L 82 58 L 18 58 Z', fill: 'FFF1F2', stroke: 'BE123C', strokeWidth: 3.8 },
      { d: 'M 30 42 L 30 58 M 70 42 L 70 58', fill: null, stroke: 'BE123C', strokeWidth: 3.5 }
    ]
  },
  // 轨交结构断面 (4)
  {
    id: 'shield-tunnel-section',
    code: 'DT',
    nameZh: '单圆盾构隧道标准断面',
    nameEn: 'Single-Circular Shield Tunnel Cross-Section',
    category: '轨交结构断面',
    defaultWidth: 160,
    defaultHeight: 160,
    defaultFill: '1E3A5F',
    defaultStroke: '1E3A5F',
    keywords: ['盾构', '隧道断面', '管片', '道床', 'shield tunnel'],
    paths: [
      { d: CIRCLE_PATH(50, 50, 44), fill: 'F1F5F9', stroke: '1E3A5F', strokeWidth: 4.5 },
      { d: CIRCLE_PATH(50, 50, 36), fill: 'FFFFFF', stroke: '334155', strokeWidth: 3.5 },
      { d: 'M 50 6 L 50 14 M 88 28 L 81 32 M 88 72 L 81 68 M 12 28 L 19 32 M 12 72 L 19 68 M 50 86 L 50 94', fill: null, stroke: '64748B', strokeWidth: 2.5 },
      { d: 'M 20 68 L 80 68 L 72 80 L 28 80 Z', fill: 'CBD5E1', stroke: '1E3A5F', strokeWidth: 3 },
      { d: 'M 36 60 L 42 60 L 42 68 L 36 68 Z M 58 60 L 64 60 L 64 68 L 58 68 Z', fill: '0F172A', stroke: null },
      { d: 'M 50 14 L 50 68 M 14 50 L 86 50', fill: null, stroke: '94A3B8', strokeWidth: 1.8 }
    ]
  },
  {
    id: 'box-station-section',
    code: 'CZ',
    nameZh: '地下明挖车站矩形断面',
    nameEn: 'Cut-and-Cover Box Station Section',
    category: '轨交结构断面',
    defaultWidth: 200,
    defaultHeight: 130,
    defaultFill: '1E3A5F',
    defaultStroke: '1E3A5F',
    keywords: ['地铁车站', '明挖车站', '矩形框架', '站厅', '站台', 'station'],
    paths: [
      { d: 'M 8 16 L 92 16 L 92 86 L 8 86 Z', fill: 'F8FAFC', stroke: '1E3A5F', strokeWidth: 5 },
      { d: 'M 14 22 L 86 22 L 86 80 L 14 80 Z', fill: 'FFFFFF', stroke: '475569', strokeWidth: 2.5 },
      { d: 'M 14 50 L 86 50', fill: null, stroke: '1E3A5F', strokeWidth: 4.5 },
      { d: 'M 38 22 L 38 80 M 62 22 L 62 80', fill: null, stroke: '334155', strokeWidth: 3.5 },
      { d: 'M 38 72 L 62 72 L 62 80 L 38 80 Z', fill: 'CBD5E1', stroke: '1E3A5F', strokeWidth: 2.5 },
      { d: 'M 20 74 L 24 74 L 24 80 L 20 80 Z M 28 74 L 32 74 L 32 80 L 28 80 Z M 68 74 L 72 74 L 72 80 L 68 80 Z M 76 74 L 80 74 L 80 80 L 76 80 Z', fill: '0F172A', stroke: null }
    ]
  },
  {
    id: 'viaduct-pier-section',
    code: 'GJ',
    nameZh: '高架桥梁墩台断面',
    nameEn: 'Elevated Viaduct Box Girder & Pier Section',
    category: '轨交结构断面',
    defaultWidth: 180,
    defaultHeight: 150,
    defaultFill: '1E3A5F',
    defaultStroke: '1E3A5F',
    keywords: ['高架', '桥墩', '箱梁', '桥梁', '承台', 'viaduct', 'pier'],
    paths: [
      { d: 'M 8 18 L 92 18 L 84 34 L 16 34 Z', fill: 'E2E8F0', stroke: '1E3A5F', strokeWidth: 4 },
      { d: 'M 26 22 L 74 22 L 70 30 L 30 30 Z', fill: 'FFFFFF', stroke: '475569', strokeWidth: 2 },
      { d: 'M 28 34 L 36 34 L 36 39 L 28 39 Z M 64 34 L 72 34 L 72 39 L 64 39 Z', fill: '334155', stroke: null },
      { d: 'M 22 39 L 78 39 L 62 49 L 38 49 Z', fill: 'CBD5E1', stroke: '1E3A5F', strokeWidth: 3.5 },
      { d: 'M 40 49 L 60 49 L 60 76 L 40 76 Z', fill: 'E2E8F0', stroke: '1E3A5F', strokeWidth: 3.5 },
      { d: 'M 24 76 L 76 76 L 76 86 L 24 86 Z', fill: 'CBD5E1', stroke: '1E3A5F', strokeWidth: 3.5 },
      { d: 'M 32 86 L 32 96 M 50 86 L 50 96 M 68 86 L 68 96', fill: null, stroke: '475569', strokeWidth: 4 }
    ]
  },
  {
    id: 'deep-pit-section',
    code: 'JK',
    nameZh: '深基坑围护支护断面',
    nameEn: 'Deep Excavation Pit Support Section',
    category: '轨交结构断面',
    defaultWidth: 190,
    defaultHeight: 140,
    defaultFill: '1E3A5F',
    defaultStroke: '1E3A5F',
    keywords: ['基坑', '围护结构', '地连墙', '支撑', 'deep pit', 'excavation'],
    paths: [
      { d: 'M 4 22 L 22 22 M 78 22 L 96 22', fill: null, stroke: '475569', strokeWidth: 4 },
      { d: 'M 18 22 L 24 22 L 24 92 L 18 92 Z M 76 22 L 82 22 L 82 92 L 76 92 Z', fill: '94A3B8', stroke: '1E3A5F', strokeWidth: 3 },
      { d: 'M 24 34 L 76 34 M 24 52 L 76 52', fill: null, stroke: '9333EA', strokeWidth: 4.5 },
      { d: 'M 24 72 L 76 72 L 76 80 L 24 80 Z', fill: 'E2E8F0', stroke: '1E3A5F', strokeWidth: 3 },
      { d: 'M 10 22 L 6 28 M 16 22 L 12 28 M 84 22 L 88 28 M 90 22 L 94 28', fill: null, stroke: '64748B', strokeWidth: 2.5 }
    ]
  },
  // 制图要素 (3)
  {
    id: 'north-arrow',
    code: 'N',
    nameZh: '指北针',
    nameEn: 'North Arrow',
    category: '制图要素',
    defaultWidth: 56,
    defaultHeight: 72,
    defaultFill: '0F172A',
    defaultStroke: '0F172A',
    keywords: ['指北针', '方向', '正北', 'north', 'compass'],
    paths: [
      { d: 'M 50 10 L 30 78 L 50 64 Z', fill: '0F172A', stroke: '0F172A', strokeWidth: 3 },
      { d: 'M 50 10 L 70 78 L 50 64 Z', fill: 'FFFFFF', stroke: '0F172A', strokeWidth: 3 },
      { d: 'M 42 94 L 42 80 L 58 94 L 58 80', fill: null, stroke: '0F172A', strokeWidth: 4 }
    ]
  },
  {
    id: 'scale-bar',
    code: 'SC',
    nameZh: '工程图比例尺',
    nameEn: 'Engineering Scale Bar',
    category: '制图要素',
    defaultWidth: 160,
    defaultHeight: 42,
    defaultFill: '0F172A',
    defaultStroke: '0F172A',
    keywords: ['比例尺', '图解比例尺', 'scale bar', '制图'],
    paths: [
      { d: 'M 6 42 L 94 42 L 94 64 L 6 64 Z', fill: 'FFFFFF', stroke: '0F172A', strokeWidth: 3.5 },
      { d: 'M 6 42 L 28 42 L 28 64 L 6 64 Z M 50 42 L 72 42 L 72 64 L 50 64 Z', fill: '0F172A', stroke: null },
      { d: 'M 6 30 L 6 42 M 28 34 L 28 42 M 50 30 L 50 42 M 72 34 L 72 42 M 94 30 L 94 42', fill: null, stroke: '0F172A', strokeWidth: 3.5 }
    ]
  },
  {
    id: 'title-block',
    code: 'TB',
    nameZh: '标准测绘工程图签框',
    nameEn: 'Standard Survey Engineering Title Block',
    category: '制图要素',
    defaultWidth: 300,
    defaultHeight: 112,
    defaultFill: 'FFFFFF',
    defaultStroke: '0F172A',
    keywords: ['图签', '标题栏', '工程图框', 'title block', '审定'],
    paths: [
      { d: 'M 4 10 L 96 10 L 96 90 L 4 90 Z', fill: 'FFFFFF', stroke: '0F172A', strokeWidth: 4 },
      { d: 'M 4 36 L 96 36 M 4 62 L 96 62', fill: null, stroke: '0F172A', strokeWidth: 3 },
      { d: 'M 54 36 L 54 90 M 75 62 L 75 90 M 28 62 L 28 90', fill: null, stroke: '0F172A', strokeWidth: 2.5 }
    ]
  }
]

function scaleSymbolPathToPresetSpace(pathData: string, scaleX = 2, scaleY = 1.5): string {
  const tokens = pathData.match(/[AaCcHhLlMmQqSsTtVvZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g)
  if (!tokens || tokens.length === 0) return pathData
  const fmt = (n: number): string => String(Number(n.toFixed(2)))
  const out: string[] = []
  let i = 0
  let cmd = ''
  while (i < tokens.length) {
    const token = tokens[i]!
    if (/^[A-Za-z]$/.test(token)) {
      cmd = token
      out.push(cmd)
      i += 1
      if (cmd === 'Z' || cmd === 'z') continue
    }
    const upper = cmd.toUpperCase()
    const num = (): number => Number.parseFloat(tokens[i++] ?? '0')
    switch (upper) {
      case 'M':
      case 'L':
      case 'T':
        out.push(fmt(num() * scaleX), fmt(num() * scaleY))
        break
      case 'H':
        out.push(fmt(num() * scaleX))
        break
      case 'V':
        out.push(fmt(num() * scaleY))
        break
      case 'C':
        out.push(
          fmt(num() * scaleX), fmt(num() * scaleY),
          fmt(num() * scaleX), fmt(num() * scaleY),
          fmt(num() * scaleX), fmt(num() * scaleY)
        )
        break
      case 'S':
      case 'Q':
        out.push(fmt(num() * scaleX), fmt(num() * scaleY), fmt(num() * scaleX), fmt(num() * scaleY))
        break
      case 'A': {
        const rx = num() * scaleX
        const ry = num() * scaleY
        const rot = num()
        const largeArc = num()
        const sweep = num()
        const x = num() * scaleX
        const y = num() * scaleY
        out.push(fmt(rx), fmt(ry), fmt(rot), String(largeArc ? 1 : 0), String(sweep ? 1 : 0), fmt(x), fmt(y))
        break
      }
      default:
        i += 1
        break
    }
  }
  return out.join(' ')
}

// ---------------------------------------------------------------------------
// design_list_survey_symbols
// ---------------------------------------------------------------------------

function createDesignListSurveySymbolsTool(): LocalTool {
  return LocalToolHost.defineTool({
    name: DESIGN_LIST_SURVEY_SYMBOLS_TOOL_NAME,
    description:
      'List RailWise AI built-in 22 professional surveying, rail transit deformation monitoring vector symbols, ' +
      'structural cross-sections, and engineering cartography title-blocks/north-arrows/scale-bars.',
    toolKind: 'tool_call',
    inputSchema: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          enum: ['控制网标志', '变形监测点', '轨交结构断面', '制图要素'],
          description: 'Optional category filter.'
        },
        search: {
          type: 'string',
          description: 'Optional keyword search (matches id, code, Chinese/English name, or keywords).'
        }
      },
      additionalProperties: false
    },
    policy: 'auto',
    shouldAdvertise: (ctx) => Boolean(ctx.guiDesign) || ctx.activeSkillIds?.includes('design') === true,
    execute: async (args) => withToolBoundary(async () => {
      const category = optionalText(args.category, 'category', 64)
      const search = optionalText(args.search, 'search', 120)?.trim().toLowerCase()
      let items = [...RAILWISE_SURVEY_SYMBOLS_CATALOG]
      if (category) {
        items = items.filter((item) => item.category === category)
      }
      if (search) {
        items = items.filter((item) =>
          item.id.toLowerCase().includes(search) ||
          item.code.toLowerCase().includes(search) ||
          item.nameZh.toLowerCase().includes(search) ||
          item.nameEn.toLowerCase().includes(search) ||
          item.keywords.some((kw) => kw.toLowerCase().includes(search))
        )
      }
      return {
        output: {
          ok: true,
          totalCatalogCount: RAILWISE_SURVEY_SYMBOLS_CATALOG.length,
          count: items.length,
          symbols: items.map((s) => ({
            id: s.id,
            code: s.code,
            nameZh: s.nameZh,
            nameEn: s.nameEn,
            category: s.category,
            defaultWidth: s.defaultWidth,
            defaultHeight: s.defaultHeight,
            defaultFill: s.defaultFill,
            defaultStroke: s.defaultStroke,
            keywords: s.keywords
          }))
        }
      }
    })
  })
}

// ---------------------------------------------------------------------------
// design_insert_survey_symbol
// ---------------------------------------------------------------------------

function createDesignInsertSurveySymbolTool(): LocalTool {
  return LocalToolHost.defineTool({
    name: DESIGN_INSERT_SURVEY_SYMBOL_TOOL_NAME,
    description:
      'Insert a typed RailWise surveying/monitoring vector symbol (with full presetPaths, survey metadata such as ' +
      'pointId, category, mileage, engineering N/E coordinates, and optional point label) onto the active Design canvas.',
    toolKind: 'tool_call',
    inputSchema: {
      type: 'object',
      properties: {
        document_id: { type: 'string' },
        page_id: { type: 'string' },
        expected_revision: { type: 'integer', minimum: 0 },
        idempotency_key: { type: 'string' },
        symbol_id: {
          type: 'string',
          description: 'One of the 22 RailWise symbol ids from design_list_survey_symbols (e.g. settlement-point, cp0-gnss, shield-tunnel-section).'
        },
        x: { type: 'number', description: 'Canvas X position (px).' },
        y: { type: 'number', description: 'Canvas Y position (px).' },
        w: { type: 'number', description: 'Optional width override (px).' },
        h: { type: 'number', description: 'Optional height override (px).' },
        rotation: { type: 'number', description: 'Optional rotation in degrees.' },
        point_id: { type: 'string', description: 'Monitoring/control point ID, e.g. DBC-01 or CPIII-102.' },
        category: { type: 'string', description: 'Optional engineering category override.' },
        mileage: { type: 'string', description: 'Section mileage, e.g. K12+350.' },
        north_m: { type: 'number', description: 'Engineering Northing coordinate X(N) in meters.' },
        east_m: { type: 'number', description: 'Engineering Easting coordinate Y(E) in meters.' },
        layer: { type: 'string', description: 'Optional CAD export layer name.' },
        label_text: { type: 'string', description: 'Optional visible callout text beside symbol (defaults to point_id if set).' },
        fill: { type: 'string', description: 'Optional 6-digit hex fill override.' },
        stroke: { type: 'string', description: 'Optional 6-digit hex stroke override.' }
      },
      required: ['document_id', 'page_id', 'expected_revision', 'idempotency_key', 'symbol_id', 'x', 'y'],
      additionalProperties: false
    },
    policy: 'auto',
    shouldAdvertise: (ctx) => Boolean(ctx.guiDesign),
    execute: async (args, context) => withToolBoundary(async () => {
      const documentId = requiredIdentifier(args.document_id, 'document_id')
      const pageId = requiredIdentifier(args.page_id, 'page_id')
      const expectedRevision = boundedInteger(args.expected_revision, 'expected_revision', 0, 1_000_000_000)
      const idempotencyKey = requiredIdentifier(args.idempotency_key, 'idempotency_key', 160)
      const activeDesign = context.guiDesign
      if (!activeDesign) {
        throw new Error('invalid_context: active Design canvas permission is unavailable')
      }
      if (
        activeDesign.documentId !== documentId ||
        activeDesign.pageId !== pageId ||
        activeDesign.expectedRevision !== expectedRevision
      ) {
        throw new Error('stale_request: Design canvas context no longer matches the active document')
      }
      const workspaceRoot = typeof context.workspace === 'string' ? context.workspace : ''
      if (!workspaceRoot) throw new Error('invalid_context: active workspace is unavailable')
      if (!guiPlanWorkspaceMatches(workspaceRoot, activeDesign.workspaceRoot)) {
        throw new Error('unsafe_path: Design canvas workspace does not match the active thread')
      }

      const symbolId = optionalText(args.symbol_id, 'symbol_id', 80)
      const symbol = RAILWISE_SURVEY_SYMBOLS_CATALOG.find((s) => s.id === symbolId)
      if (!symbol) {
        throw new Error(`invalid_input: unknown symbol_id "${String(args.symbol_id)}"`)
      }

      const x = boundedNumber(args.x, 'x', -100_000, 100_000)
      const y = boundedNumber(args.y, 'y', -100_000, 100_000)
      const w = boundedNumber(args.w, 'w', 8, 10_000, symbol.defaultWidth)
      const h = boundedNumber(args.h, 'h', 8, 10_000, symbol.defaultHeight)
      const rotation = boundedNumber(args.rotation, 'rotation', -3600, 3600, 0)
      const pointId = optionalText(args.point_id, 'point_id', 120)
      const category = optionalText(args.category, 'category', 120) ?? symbol.category
      const mileage = optionalText(args.mileage, 'mileage', 120)
      const layer = optionalText(args.layer, 'layer', 120)
      const northM = args.north_m !== undefined ? boundedNumber(args.north_m, 'north_m', -1e9, 1e9) : undefined
      const eastM = args.east_m !== undefined ? boundedNumber(args.east_m, 'east_m', -1e9, 1e9) : undefined
      const fill = optionalColor(args.fill, 'fill') ?? symbol.defaultFill
      const stroke = optionalColor(args.stroke, 'stroke') ?? symbol.defaultStroke

      const presetPaths = symbol.paths.map((p) => ({
        d: scaleSymbolPathToPresetSpace(p.d, 2, 1.5),
        ...(p.fill !== undefined ? { fill: p.fill } : {}),
        ...(p.stroke !== undefined ? { stroke: p.stroke } : {}),
        ...(p.strokeWidth !== undefined ? { strokeWidth: Number((p.strokeWidth * 1.75).toFixed(2)) } : {}),
        ...(p.opacity !== undefined ? { opacity: p.opacity } : {})
      }))

      const surveyMeta: Record<string, unknown> = {
        symbolId: symbol.id,
        category,
        ...(pointId ? { pointId } : {}),
        ...(mileage ? { mileage } : {}),
        ...(northM !== undefined ? { northM } : {}),
        ...(eastM !== undefined ? { eastM } : {}),
        ...(layer ? { layer } : {})
      }

      const symbolElementId = `el_survey_${randomUUID().replaceAll('-', '')}`
      const operations: CanvasOperation[] = [
        {
          kind: 'add',
          element: {
            id: symbolElementId,
            type: 'preset',
            presetName: `survey:${symbol.id}`,
            name: pointId ? `${symbol.code} · ${pointId}` : symbol.nameZh,
            x: Math.round(x),
            y: Math.round(y),
            w: Math.round(w),
            h: Math.round(h),
            rotation,
            fill,
            stroke,
            pathData: presetPaths[0]?.d ?? 'M 0 0 L 200 0 L 200 150 L 0 150 Z',
            presetPaths,
            surveyMeta,
            zIndex: 0
          }
        }
      ]

      const labelText = optionalText(args.label_text, 'label_text', 200) ?? pointId
      if (labelText) {
        const displayLabel = mileage ? `${labelText} (${mileage})` : labelText
        operations.push({
          kind: 'add',
          element: {
            id: `el_survey_lbl_${randomUUID().replaceAll('-', '')}`,
            type: 'text',
            name: `${labelText}-标注`,
            x: Math.round(x + w + 6),
            y: Math.round(y + Math.max(0, (h - 20) / 2)),
            w: Math.max(72, displayLabel.length * 10),
            h: 22,
            rotation: 0,
            text: displayLabel,
            fontSize: 13,
            fontWeight: '600',
            fill: stroke ?? '0F172A',
            textAlign: 'left',
            surveyMeta,
            zIndex: 1
          }
        })
      }

      return {
        output: {
          ok: true,
          status: 'pending_canvas_apply',
          symbol: { id: symbol.id, code: symbol.code, nameZh: symbol.nameZh },
          surveyMeta,
          message: `Prepared survey symbol ${symbol.nameZh}${pointId ? ` (${pointId})` : ''} for active canvas.`,
          designCanvasCommand: {
            schema: 'workwise.design.command',
            version: 1,
            idempotencyKey,
            workspaceRoot,
            documentId,
            pageId,
            expectedRevision,
            operations
          }
        }
      }
    })
  })
}

// ---------------------------------------------------------------------------
// design_manage_pages
// ---------------------------------------------------------------------------

function createDesignManagePagesTool(): LocalTool {
  return LocalToolHost.defineTool({
    name: DESIGN_MANAGE_PAGES_TOOL_NAME,
    description:
      'Manage pages in the currently open RailWise AI Design document: add, duplicate, reorder, delete, or resize pages.',
    toolKind: 'tool_call',
    inputSchema: {
      type: 'object',
      properties: {
        document_id: { type: 'string' },
        expected_revision: { type: 'integer', minimum: 0 },
        idempotency_key: { type: 'string' },
        action: {
          type: 'string',
          enum: ['add', 'duplicate', 'reorder', 'delete', 'resize']
        },
        page_id: { type: 'string', description: 'Target page id for duplicate, delete, or resize.' },
        name: { type: 'string', description: 'Optional name for newly added page.' },
        format: {
          type: 'string',
          enum: ['ppt169', 'ppt43', 'a4', 'poster-a2', 'social-square', 'social-story', 'wechat-cover', 'banner', 'custom']
        },
        width: { type: 'integer', minimum: 64, maximum: 20000 },
        height: { type: 'integer', minimum: 64, maximum: 20000 },
        from_index: { type: 'integer', minimum: 0, maximum: 255 },
        to_index: { type: 'integer', minimum: 0, maximum: 255 }
      },
      required: ['document_id', 'expected_revision', 'idempotency_key', 'action'],
      additionalProperties: false
    },
    policy: 'auto',
    shouldAdvertise: (ctx) => Boolean(ctx.guiDesign),
    execute: async (args, context) => withToolBoundary(async () => {
      const documentId = requiredIdentifier(args.document_id, 'document_id')
      const expectedRevision = boundedInteger(args.expected_revision, 'expected_revision', 0, 1_000_000_000)
      const idempotencyKey = requiredIdentifier(args.idempotency_key, 'idempotency_key', 160)
      const action = String(args.action)
      if (!['add', 'duplicate', 'reorder', 'delete', 'resize'].includes(action)) {
        throw new Error('invalid_input: action must be add, duplicate, reorder, delete or resize')
      }

      const activeDesign = context.guiDesign
      if (!activeDesign) {
        throw new Error('invalid_context: active Design canvas permission is unavailable')
      }
      if (activeDesign.documentId !== documentId || activeDesign.expectedRevision !== expectedRevision) {
        throw new Error('stale_request: Design canvas context no longer matches the active document')
      }
      const workspaceRoot = typeof context.workspace === 'string' ? context.workspace : ''
      if (!workspaceRoot) throw new Error('invalid_context: active workspace is unavailable')
      if (!guiPlanWorkspaceMatches(workspaceRoot, activeDesign.workspaceRoot)) {
        throw new Error('unsafe_path: Design canvas workspace does not match the active thread')
      }

      const pageCommand: Record<string, unknown> = {
        schema: 'workwise.design.page_command',
        version: 1,
        idempotencyKey,
        workspaceRoot,
        documentId,
        expectedRevision,
        action
      }

      if (action === 'add') {
        const name = optionalText(args.name, 'name', 200)
        const format = optionalText(args.format, 'format', 40)
        if (name) pageCommand.name = name
        if (format) pageCommand.format = format
        if (args.width !== undefined) pageCommand.width = boundedInteger(args.width, 'width', 64, 20_000)
        if (args.height !== undefined) pageCommand.height = boundedInteger(args.height, 'height', 64, 20_000)
      } else if (action === 'duplicate' || action === 'delete') {
        pageCommand.pageId = args.page_id !== undefined
          ? requiredIdentifier(args.page_id, 'page_id')
          : activeDesign.pageId
      } else if (action === 'reorder') {
        pageCommand.fromIndex = boundedInteger(args.from_index, 'from_index', 0, 255)
        pageCommand.toIndex = boundedInteger(args.to_index, 'to_index', 0, 255)
      } else if (action === 'resize') {
        pageCommand.pageId = args.page_id !== undefined
          ? requiredIdentifier(args.page_id, 'page_id')
          : activeDesign.pageId
        pageCommand.width = boundedInteger(args.width, 'width', 64, 20_000)
        pageCommand.height = boundedInteger(args.height, 'height', 64, 20_000)
      }

      return {
        output: {
          ok: true,
          status: 'pending_page_action',
          message: `Validated page action "${action}" for Design document ${documentId}.`,
          designPageCommand: pageCommand
        }
      }
    })
  })
}
