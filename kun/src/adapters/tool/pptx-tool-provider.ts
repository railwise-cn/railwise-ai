import { lstat, readFile } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import type { CapabilityToolProvider } from './capability-registry.js'
import { LocalToolHost, type LocalTool } from './local-tool-host.js'
import { resolveWorkspacePath, withToolBoundary } from './builtin-tool-utils.js'
import { guiPlanWorkspaceMatches } from '../../shared/gui-plan.js'

export const PPTX_PROPOSE_OPERATIONS_TOOL_NAME = 'pptx_propose_operations'
export const PPTX_INSERT_IMAGE_TOOL_NAME = 'pptx_insert_image'

const MAX_PPTX_IMAGE_BYTES = 12 * 1024 * 1024
const DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=\s]+$/i

export type PptxToolProviderBuildResult = {
  providers: CapabilityToolProvider[]
  available: boolean
}

export function buildPptxToolProviders(): PptxToolProviderBuildResult {
  const provider: CapabilityToolProvider = {
    id: 'pptx-native',
    kind: 'gui',
    enabled: true,
    available: true,
    tools: [
      createPptxProposeOperationsTool(),
      createPptxInsertImageTool()
    ]
  }
  return { providers: [provider], available: true }
}

function createPptxProposeOperationsTool(): LocalTool {
  return LocalToolHost.defineTool({
    name: PPTX_PROPOSE_OPERATIONS_TOOL_NAME,
    description:
      'Propose one atomic, undoable batch of structured edits to the currently open native PPTX slide. ' +
      'Supports updating existing elements (text, textSegments, textStyle, shapeStyle, geometry, opacity, tableData, chartData, SmartArt), ' +
      'adding new elements (text, shape, line, image), deleting non-protected elements, and adding/moving/deleting slides. ' +
      'The user reviews and applies the proposal in the PPTX editor.',
    toolKind: 'tool_call',
    inputSchema: {
      type: 'object',
      properties: {
        summary: {
          type: 'string',
          description: 'Concise user-facing summary of what this edit batch changes.'
        },
        updates: {
          type: 'array',
          maxItems: 1000,
          items: {
            type: 'object',
            properties: {
              elementId: { type: 'string' },
              element_id: { type: 'string' },
              patch: { type: 'object', additionalProperties: true }
            },
            required: ['patch']
          }
        },
        additions: {
          type: 'array',
          maxItems: 100,
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              type: { type: 'string', enum: ['text', 'shape', 'line', 'image'] },
              x: { type: 'number' },
              y: { type: 'number' },
              width: { type: 'number' },
              height: { type: 'number' },
              rotation: { type: 'number' },
              name: { type: 'string' },
              text: { type: 'string' },
              textStyle: { type: 'object', additionalProperties: true },
              shapeStyle: { type: 'object', additionalProperties: true },
              src: { type: 'string', description: 'For image additions: base64 data:image/* URI.' }
            },
            required: ['type', 'x', 'y', 'width', 'height'],
            additionalProperties: true
          }
        },
        deletions: {
          type: 'array',
          maxItems: 200,
          items: { type: 'string' }
        },
        slide_ops: {
          type: 'array',
          maxItems: 50,
          items: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: ['add', 'delete', 'move'] },
              afterIndex: { type: 'integer', minimum: 0 },
              after_index: { type: 'integer', minimum: 0 },
              index: { type: 'integer', minimum: 0 },
              from: { type: 'integer', minimum: 0 },
              to: { type: 'integer', minimum: 0 }
            },
            required: ['kind']
          }
        },
        slideOps: {
          type: 'array',
          maxItems: 50,
          items: { type: 'object', additionalProperties: true }
        }
      },
      required: ['summary']
    },
    policy: 'auto',
    shouldAdvertise: (context) => Boolean(context.guiPptx),
    execute: async (args, context) => withToolBoundary(async () => {
      const active = context.guiPptx
      if (!active) {
        throw new Error('invalid_context: active native PPTX context is unavailable')
      }
      const workspaceRoot = typeof context.workspace === 'string' ? context.workspace : ''
      if (!workspaceRoot || !guiPlanWorkspaceMatches(workspaceRoot, active.workspaceRoot)) {
        throw new Error('unsafe_path: active PPTX workspace does not match the thread workspace')
      }
      const summary = typeof args.summary === 'string' ? args.summary.trim() : ''
      if (!summary) {
        throw new Error('invalid_input: summary is required')
      }
      const rawUpdates = Array.isArray(args.updates) ? args.updates : []
      const rawAdditions = Array.isArray(args.additions) ? args.additions : []
      const rawDeletions = Array.isArray(args.deletions) ? args.deletions : []
      const rawSlideOps = Array.isArray(args.slideOps)
        ? args.slideOps
        : Array.isArray(args.slide_ops)
          ? args.slide_ops
          : []
      if (rawUpdates.length + rawAdditions.length + rawDeletions.length + rawSlideOps.length === 0) {
        throw new Error('invalid_input: proposal must include at least one update, addition, deletion, or slide operation')
      }
      if (rawUpdates.length > 1000 || rawAdditions.length > 100 || rawDeletions.length > 200 || rawSlideOps.length > 50) {
        throw new Error('resource_limit: proposal exceeds operation batch bounds')
      }

      const updates = rawUpdates.map((entry, idx) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          throw new Error(`invalid_input: updates[${idx}] must be an object`)
        }
        const record = entry as Record<string, unknown>
        const elementId =
          typeof record.elementId === 'string' && record.elementId.trim()
            ? record.elementId.trim()
            : typeof record.element_id === 'string' && record.element_id.trim()
              ? record.element_id.trim()
              : ''
        if (!elementId) {
          throw new Error(`invalid_input: updates[${idx}].elementId is required`)
        }
        if (!record.patch || typeof record.patch !== 'object' || Array.isArray(record.patch)) {
          throw new Error(`invalid_input: updates[${idx}].patch must be an object`)
        }
        return { elementId, patch: record.patch as Record<string, unknown> }
      })

      const additions = rawAdditions.map((entry, idx) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          throw new Error(`invalid_input: additions[${idx}] must be an object`)
        }
        return entry as Record<string, unknown>
      })

      const deletions = rawDeletions.map((id, idx) => {
        if (typeof id !== 'string' || !id.trim()) {
          throw new Error(`invalid_input: deletions[${idx}] must be a non-empty element id`)
        }
        return id.trim()
      })

      const slideOps = rawSlideOps.map((entry, idx) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          throw new Error(`invalid_input: slide_ops[${idx}] must be an object`)
        }
        const op = entry as Record<string, unknown>
        if (op.kind === 'add') {
          const after = op.afterIndex ?? op.after_index
          return after !== undefined ? { kind: 'add' as const, afterIndex: Number(after) } : { kind: 'add' as const }
        }
        if (op.kind === 'delete') {
          return { kind: 'delete' as const, index: Number(op.index) }
        }
        if (op.kind === 'move') {
          return { kind: 'move' as const, from: Number(op.from), to: Number(op.to) }
        }
        throw new Error(`invalid_input: slide_ops[${idx}].kind is invalid`)
      })

      return {
        output: {
          ok: true,
          status: 'pending_pptx_proposal',
          message: `Prepared native PPTX proposal (${updates.length} updates, ${additions.length} additions, ${deletions.length} deletions, ${slideOps.length} slide ops) for user confirmation.`,
          pptxProposal: {
            schema: 'workwise.pptx.proposal',
            version: 1,
            documentId: active.documentId,
            slideId: active.slideId,
            slideIndex: active.slideIndex,
            revision: active.revision,
            summary,
            updates,
            additions,
            deletions,
            slideOps
          }
        }
      }
    })
  })
}

function mimeForImageExtension(path: string): string | null {
  switch (extname(path).toLowerCase()) {
    case '.png':
      return 'image/png'
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg'
    case '.webp':
      return 'image/webp'
    case '.gif':
      return 'image/gif'
    default:
      return null
  }
}

function matchesImageSignature(bytes: Buffer, mime: string): boolean {
  if (bytes.byteLength < 8) return false
  if (mime === 'image/png') {
    return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  }
  if (mime === 'image/jpeg') {
    return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  }
  if (mime === 'image/gif') {
    const header = bytes.subarray(0, 6).toString('ascii')
    return header === 'GIF87a' || header === 'GIF89a'
  }
  if (mime === 'image/webp') {
    return (
      bytes.byteLength >= 12 &&
      bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
      bytes.subarray(8, 12).toString('ascii') === 'WEBP'
    )
  }
  return false
}

function createPptxInsertImageTool(): LocalTool {
  return LocalToolHost.defineTool({
    name: PPTX_INSERT_IMAGE_TOOL_NAME,
    description:
      'Insert a workspace image (for example one created by generate_image or already stored in the workspace) onto the currently open native PPTX slide as an undoable proposal.',
    toolKind: 'tool_call',
    inputSchema: {
      type: 'object',
      properties: {
        image_path: {
          type: 'string',
          description: 'Workspace-relative path to a PNG, JPEG, WebP, or GIF image file.'
        },
        data_url: {
          type: 'string',
          description: 'Optional base64 data:image/* URI if image_path is not provided.'
        },
        x: { type: 'number', description: 'Left coordinate on slide canvas (px). Defaults to 160.' },
        y: { type: 'number', description: 'Top coordinate on slide canvas (px). Defaults to 120.' },
        width: { type: 'number', description: 'Image width on slide canvas (px). Defaults to 480.' },
        height: { type: 'number', description: 'Image height on slide canvas (px). Defaults to 320.' },
        name: { type: 'string', description: 'Optional display name for the image element.' },
        summary: { type: 'string', description: 'Optional proposal summary.' }
      }
    },
    policy: 'auto',
    shouldAdvertise: (context) => Boolean(context.guiPptx),
    execute: async (args, context) => withToolBoundary(async () => {
      const active = context.guiPptx
      if (!active) {
        throw new Error('invalid_context: active native PPTX context is unavailable')
      }
      const workspaceRoot = typeof context.workspace === 'string' ? context.workspace : ''
      if (!workspaceRoot || !guiPlanWorkspaceMatches(workspaceRoot, active.workspaceRoot)) {
        throw new Error('unsafe_path: active PPTX workspace does not match the thread workspace')
      }

      let src = ''
      let resolvedName = typeof args.name === 'string' && args.name.trim() ? args.name.trim() : 'Image'
      const rawPath = typeof args.image_path === 'string' ? args.image_path.trim() : ''
      const rawDataUrl = typeof args.data_url === 'string' ? args.data_url.trim() : ''

      if (rawPath) {
        const resolved = await resolveWorkspacePath(rawPath, context)
        const info = await lstat(resolved.absolutePath)
        if (info.isSymbolicLink() || !info.isFile() || info.size <= 0 || info.size > MAX_PPTX_IMAGE_BYTES) {
          throw new Error('unsafe_path: image_path must be a regular file under 12 MiB')
        }
        const mime = mimeForImageExtension(resolved.absolutePath)
        if (!mime) {
          throw new Error('invalid_input: unsupported image extension (use png, jpg, jpeg, webp, or gif)')
        }
        const bytes = await readFile(resolved.absolutePath)
        if (!matchesImageSignature(bytes, mime)) {
          throw new Error('invalid_input: image bytes do not match the file extension')
        }
        src = `data:${mime};base64,${bytes.toString('base64')}`
        if (resolvedName === 'Image') resolvedName = basename(resolved.absolutePath)
      } else if (rawDataUrl) {
        if (!DATA_IMAGE_RE.test(rawDataUrl) || rawDataUrl.length > MAX_PPTX_IMAGE_BYTES * 1.4) {
          throw new Error('invalid_input: data_url must be a bounded base64 data:image/* URI')
        }
        src = rawDataUrl
      } else {
        throw new Error('invalid_input: provide either image_path or data_url')
      }

      const x = typeof args.x === 'number' && Number.isFinite(args.x) ? args.x : 160
      const y = typeof args.y === 'number' && Number.isFinite(args.y) ? args.y : 120
      const width = typeof args.width === 'number' && Number.isFinite(args.width) && args.width > 0 ? args.width : 480
      const height = typeof args.height === 'number' && Number.isFinite(args.height) && args.height > 0 ? args.height : 320
      const summary =
        typeof args.summary === 'string' && args.summary.trim()
          ? args.summary.trim()
          : `Insert image "${resolvedName}" onto slide ${active.slideIndex + 1}`

      return {
        output: {
          ok: true,
          status: 'pending_pptx_proposal',
          message: `Prepared image insertion proposal for "${resolvedName}" on slide ${active.slideIndex + 1}.`,
          pptxProposal: {
            schema: 'workwise.pptx.proposal',
            version: 1,
            documentId: active.documentId,
            slideId: active.slideId,
            slideIndex: active.slideIndex,
            revision: active.revision,
            summary,
            updates: [],
            additions: [{ type: 'image', name: resolvedName, x, y, width, height, src }],
            deletions: [],
            slideOps: []
          }
        }
      }
    })
  })
}
