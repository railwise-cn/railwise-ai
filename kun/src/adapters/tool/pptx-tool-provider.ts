import { lstat, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { basename, dirname, extname, join } from 'node:path'
import JSZip from 'jszip'
import type { CapabilityToolProvider } from './capability-registry.js'
import { LocalToolHost, type LocalTool } from './local-tool-host.js'
import { resolveWorkspacePath, withToolBoundary } from './builtin-tool-utils.js'
import { guiPlanWorkspaceMatches } from '../../shared/gui-plan.js'

export const PPTX_PROPOSE_OPERATIONS_TOOL_NAME = 'pptx_propose_operations'
export const PPTX_INSERT_IMAGE_TOOL_NAME = 'pptx_insert_image'
export const PPTX_AUDIT_DECK_CONSISTENCY_TOOL_NAME = 'pptx_audit_deck_consistency'
export const PPTX_APPLY_DECK_STYLE_TOOL_NAME = 'pptx_apply_deck_style'

const MAX_PPTX_IMAGE_BYTES = 12 * 1024 * 1024
const MAX_PPTX_DECK_BYTES = 100 * 1024 * 1024
const EMU_PER_PX = 9525
const DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=\s]+$/i
const HEX_COLOR_RE = /^#?([0-9a-fA-F]{6})$/

export type DeckSlideTextRun = {
  text: string
  fontFamily?: string
  fontSize?: number
  color?: string
  bold?: boolean
}

export type DeckSlideElementModel = {
  id: string
  type: string
  name?: string
  placeholderType?: string
  x: number
  y: number
  width: number
  height: number
  text?: string
  fontFamily?: string
  fontSize?: number
  bold?: boolean
  color?: string
  fillColor?: string
  strokeColor?: string
  hasSlideNumberField?: boolean
  protected?: boolean
  locks?: {
    noMove?: boolean
    noResize?: boolean
    noTextEdit?: boolean
    noSelect?: boolean
  }
  runs?: DeckSlideTextRun[]
}

export type DeckSlideModel = {
  slideId: string
  slideIndex: number
  width: number
  height: number
  backgroundColor?: string
  hidden?: boolean
  elements: DeckSlideElementModel[]
}

export type DeckConsistencyIssueCategory =
  | 'font-family-sprawl'
  | 'title-size-drift'
  | 'title-position-drift'
  | 'bounds-overflow-risk'
  | 'text-overflow-risk'
  | 'missing-title'
  | 'missing-slide-number'
  | 'low-contrast'

export type DeckConsistencyIssue = {
  id: string
  severity: 'error' | 'warning' | 'info'
  category: DeckConsistencyIssueCategory
  slideIndex: number
  slideId?: string
  elementId?: string
  message: string
  currentValue?: string | number
  recommendedValue?: string | number
}

export type DeckStyleSpec = {
  titleFont?: string
  titleSize?: number
  titleColor?: string
  bodyFont?: string
  bodySize?: number
  bodyColor?: string
  accentColor?: string
  margins?: {
    left: number
    right: number
    top: number
    bottom: number
  }
  alignTitles?: boolean
}

export type DeckConsistencyAuditResult = {
  slideCount: number
  metrics: {
    distinctFontFamilies: string[]
    fontFamilyCounts: Record<string, number>
    dominantTitleFont: string | null
    dominantTitleSize: number | null
    dominantTitlePosition: { x: number; y: number } | null
    dominantBodyFont: string | null
    dominantBodySize: number | null
    issueCountsByCategory: Record<string, number>
    score: number
  }
  issues: DeckConsistencyIssue[]
  fixPlan: {
    summary: string
    recommendedStyle: {
      titleFont: string
      titleSize: number
      titleColor: string
      bodyFont: string
      bodySize: number
      bodyColor: string
      accentColor: string
      marginPx: number
    }
    steps: Array<{
      priority: 'high' | 'medium' | 'low'
      category: DeckConsistencyIssueCategory
      targetSlides: number[]
      action: string
      toolCallHint: string
    }>
  }
}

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
      createPptxInsertImageTool(),
      createPptxAuditDeckConsistencyTool(),
      createPptxApplyDeckStyleTool()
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

// ---------------------------------------------------------------------------
// Deck-wide Consistency Audit & Style Harmonization Engine
// ---------------------------------------------------------------------------

function normalizeHex6(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const m = raw.trim().match(HEX_COLOR_RE)
  return m?.[1] ? m[1].toUpperCase() : undefined
}

function relativeLuminance(hex6: string): number {
  const channel = (start: number): number => {
    const srgb = Number.parseInt(hex6.slice(start, start + 2), 16) / 255
    return srgb <= 0.03928 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4)
}

export function wcagContrastRatio(fgHex6: string, bgHex6: string): number {
  const l1 = relativeLuminance(fgHex6)
  const l2 = relativeLuminance(bgHex6)
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}

function medianNumber(values: readonly number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

function xmlAttr(tag: string, name: string): string | undefined {
  const re = new RegExp(`\\b(?:[a-z0-9_-]+:)?${name}="([^"]*)"`, 'i')
  return tag.match(re)?.[1]
}

function parseSlideXmlToModel(
  xml: string,
  slideIndex: number,
  slideId: string,
  width: number,
  height: number
): DeckSlideModel {
  const bgMatch = xml.match(/<p:bg\b[\s\S]*?<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/i)
  const backgroundColor = bgMatch?.[1]?.toUpperCase()
  const hidden = /<p:sld\b[^>]*\bshow="0"/i.test(xml)

  const elements: DeckSlideElementModel[] = []
  const spRe = /<p:(sp|pic|cxnSp|graphicFrame)\b[\s\S]*?<\/p:\1>/g
  let autoIdx = 0

  for (const match of xml.matchAll(spRe)) {
    const block = match[0]
    const tag = match[1] ?? 'sp'
    autoIdx += 1

    const cNvPrTag = block.match(/<p:cNvPr\b[^>]*\/?>/i)?.[0] ?? ''
    const id = xmlAttr(cNvPrTag, 'id') || `el_${slideIndex + 1}_${autoIdx}`
    const name = xmlAttr(cNvPrTag, 'name')

    const phTag = block.match(/<p:ph\b[^>]*\/?>/i)?.[0]
    const placeholderType = phTag ? xmlAttr(phTag, 'type') || 'body' : undefined

    const offTag = block.match(/<a:off\b[^>]*\/?>/i)?.[0] ?? ''
    const extTag = block.match(/<a:ext\b[^>]*\/?>/i)?.[0] ?? ''
    const x = Math.round((Number(xmlAttr(offTag, 'x') ?? 0) || 0) / EMU_PER_PX)
    const y = Math.round((Number(xmlAttr(offTag, 'y') ?? 0) || 0) / EMU_PER_PX)
    const w = Math.round((Number(xmlAttr(extTag, 'cx') ?? 0) || 0) / EMU_PER_PX)
    const h = Math.round((Number(xmlAttr(extTag, 'cy') ?? 0) || 0) / EMU_PER_PX)

    const spPrBlock = block.match(/<p:spPr\b[\s\S]*?<\/p:spPr>/i)?.[0] ?? ''
    const spPrWithoutLn = spPrBlock.replace(/<a:ln\b[\s\S]*?<\/a:ln>/gi, '')
    const fillColor = spPrWithoutLn.match(/<a:solidFill\b[\s\S]*?<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/i)?.[1]?.toUpperCase()
    const lnBlock = spPrBlock.match(/<a:ln\b[\s\S]*?<\/a:ln>/i)?.[0] ?? ''
    const strokeColor = lnBlock.match(/<a:solidFill\b[\s\S]*?<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/i)?.[1]?.toUpperCase()

    const lockTag = block.match(/<a:(?:spLocks|picLocks|cxnSpLocks)\b[^>]*\/?>/i)?.[0] ?? ''
    const locks = lockTag
      ? {
          ...(xmlAttr(lockTag, 'noMove') === '1' ? { noMove: true } : {}),
          ...(xmlAttr(lockTag, 'noResize') === '1' ? { noResize: true } : {}),
          ...(xmlAttr(lockTag, 'noTextEdit') === '1' ? { noTextEdit: true } : {}),
          ...(xmlAttr(lockTag, 'noSelect') === '1' ? { noSelect: true } : {})
        }
      : undefined

    const hasSlideNumberField =
      placeholderType === 'sldNum' ||
      /<a:fld\b[^>]*\btype="slidenum"/i.test(block)

    const runs: DeckSlideTextRun[] = []
    const runRe = /<a:(?:r|fld)\b[\s\S]*?<\/a:(?:r|fld)>/g
    for (const runMatch of block.matchAll(runRe)) {
      const rBlock = runMatch[0]
      const textParts = [...rBlock.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)].map((m) => decodeXmlEntities(m[1] ?? ''))
      const runText = textParts.join('')
      if (!runText) continue
      const rPrBlock = rBlock.match(/<a:rPr\b[^>]*\/>|<a:rPr\b[^>]*>[\s\S]*?<\/a:rPr>/i)?.[0] ?? ''
      const szRaw = xmlAttr(rPrBlock, 'sz')
      const fontSize = szRaw ? Number(szRaw) / 100 : undefined
      const bold = xmlAttr(rPrBlock, 'b') === '1' ? true : undefined
      const latinFont = rPrBlock.match(/<a:latin\b[^>]*\btypeface="([^"]+)"/i)?.[1]
      const eaFont = rPrBlock.match(/<a:ea\b[^>]*\btypeface="([^"]+)"/i)?.[1]
      const fontFamily = (eaFont && !eaFont.startsWith('+'))
        ? eaFont
        : (latinFont && !latinFont.startsWith('+'))
          ? latinFont
          : eaFont || latinFont
      const color = rPrBlock.match(/<a:solidFill\b[\s\S]*?<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/i)?.[1]?.toUpperCase()
      runs.push({
        text: runText,
        ...(fontFamily ? { fontFamily } : {}),
        ...(fontSize !== undefined && Number.isFinite(fontSize) ? { fontSize } : {}),
        ...(color ? { color } : {}),
        ...(bold !== undefined ? { bold } : {})
      })
    }

    const fullText = runs.map((r) => r.text).join('')
    const primaryRun = runs.find((r) => r.text.trim().length > 0) ?? runs[0]
    const inferredType =
      tag === 'pic'
        ? 'image'
        : tag === 'cxnSp'
          ? 'line'
          : tag === 'graphicFrame'
            ? /<a:tbl\b/i.test(block)
              ? 'table'
              : /<c:chart\b/i.test(block)
                ? 'chart'
                : 'graphicFrame'
            : fullText.trim().length > 0 || /<p:txBody\b/i.test(block)
              ? 'text'
              : 'shape'

    elements.push({
      id,
      type: inferredType,
      ...(name ? { name } : {}),
      ...(placeholderType ? { placeholderType } : {}),
      x,
      y,
      width: w,
      height: h,
      ...(fullText ? { text: fullText } : {}),
      ...(primaryRun?.fontFamily ? { fontFamily: primaryRun.fontFamily } : {}),
      ...(primaryRun?.fontSize !== undefined ? { fontSize: primaryRun.fontSize } : {}),
      ...(primaryRun?.bold !== undefined ? { bold: primaryRun.bold } : {}),
      ...(primaryRun?.color ? { color: primaryRun.color } : {}),
      ...(fillColor ? { fillColor } : {}),
      ...(strokeColor ? { strokeColor } : {}),
      ...(hasSlideNumberField ? { hasSlideNumberField: true } : {}),
      ...(locks && Object.keys(locks).length > 0 ? { locks } : {}),
      ...(runs.length > 0 ? { runs } : {})
    })
  }

  return {
    slideId,
    slideIndex,
    width,
    height,
    ...(backgroundColor ? { backgroundColor } : {}),
    ...(hidden ? { hidden: true } : {}),
    elements
  }
}

export async function parsePptxBufferToDeckSlides(
  bytes: Buffer | Uint8Array
): Promise<{ slides: DeckSlideModel[]; slideParts: string[]; width: number; height: number }> {
  const zip = await JSZip.loadAsync(bytes)
  let width = 1280
  let height = 720
  const presXml = await zip.file('ppt/presentation.xml')?.async('string')
  const relsXml = await zip.file('ppt/_rels/presentation.xml.rels')?.async('string')

  if (presXml) {
    const sldSzTag = presXml.match(/<p:sldSz\b[^>]*\/?>/i)?.[0]
    if (sldSzTag) {
      const cx = Number(xmlAttr(sldSzTag, 'cx') ?? 0)
      const cy = Number(xmlAttr(sldSzTag, 'cy') ?? 0)
      if (Number.isFinite(cx) && cx > 0) width = Math.round(cx / EMU_PER_PX)
      if (Number.isFinite(cy) && cy > 0) height = Math.round(cy / EMU_PER_PX)
    }
  }

  let slideParts: string[] = []
  if (presXml && relsXml) {
    const targetByRelId = new Map<string, string>()
    for (const rel of relsXml.matchAll(/<Relationship\b[^>]*\/?>/gi)) {
      const id = xmlAttr(rel[0], 'Id')
      const target = xmlAttr(rel[0], 'Target')
      if (id && target) {
        const clean = target.replace(/^\/+/, '').startsWith('ppt/')
          ? target.replace(/^\/+/, '')
          : `ppt/${target.replace(/^\.\//, '')}`
        targetByRelId.set(id, clean)
      }
    }
    for (const sldId of presXml.matchAll(/<p:sldId\b[^>]*\/?>/gi)) {
      const rId = xmlAttr(sldId[0], 'id') && sldId[0].match(/\br:id="([^"]+)"/i)?.[1]
      const target = rId ? targetByRelId.get(rId) : undefined
      if (target && zip.file(target)) {
        slideParts.push(target)
      }
    }
  }
  if (slideParts.length === 0) {
    slideParts = Object.keys(zip.files)
      .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
      .sort((a, b) => {
        const na = Number(a.match(/slide(\d+)\.xml$/i)?.[1] ?? 0)
        const nb = Number(b.match(/slide(\d+)\.xml$/i)?.[1] ?? 0)
        return na - nb
      })
  }

  const slides: DeckSlideModel[] = []
  for (let i = 0; i < slideParts.length; i += 1) {
    const part = slideParts[i]!
    const xml = await zip.file(part)?.async('string')
    if (!xml) continue
    slides.push(parseSlideXmlToModel(xml, i, part, width, height))
  }
  return { slides, slideParts, width, height }
}

function normalizeStructuredSlideInput(
  rawSlides: readonly unknown[],
  defaultWidth: number,
  defaultHeight: number
): DeckSlideModel[] {
  const out: DeckSlideModel[] = []
  for (let idx = 0; idx < rawSlides.length; idx += 1) {
    const raw = rawSlides[idx]
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error(`invalid_input: slides[${idx}] must be an object`)
    }
    const s = raw as Record<string, unknown>
    const slideIndex =
      typeof s.slideIndex === 'number' && Number.isInteger(s.slideIndex) && s.slideIndex >= 0
        ? s.slideIndex
        : idx
    const slideId =
      typeof s.slideId === 'string' && s.slideId.trim()
        ? s.slideId.trim()
        : typeof s.id === 'string' && s.id.trim()
          ? s.id.trim()
          : `slide_${slideIndex + 1}`
    const width =
      typeof s.width === 'number' && Number.isFinite(s.width) && s.width > 0 ? s.width : defaultWidth
    const height =
      typeof s.height === 'number' && Number.isFinite(s.height) && s.height > 0 ? s.height : defaultHeight
    const backgroundColor = normalizeHex6(s.backgroundColor)
    const rawElements = Array.isArray(s.elements) ? s.elements : []

    const elements: DeckSlideElementModel[] = []
    for (let eIdx = 0; eIdx < rawElements.length; eIdx += 1) {
      const re = rawElements[eIdx]
      if (!re || typeof re !== 'object' || Array.isArray(re)) continue
      const rec = re as Record<string, unknown>
      const textStyle =
        rec.textStyle && typeof rec.textStyle === 'object' && !Array.isArray(rec.textStyle)
          ? (rec.textStyle as Record<string, unknown>)
          : undefined
      const shapeStyle =
        rec.shapeStyle && typeof rec.shapeStyle === 'object' && !Array.isArray(rec.shapeStyle)
          ? (rec.shapeStyle as Record<string, unknown>)
          : undefined
      const rawSegments = Array.isArray(rec.textSegments)
        ? rec.textSegments
        : Array.isArray(rec.runs)
          ? rec.runs
          : []
      const runs: DeckSlideTextRun[] = []
      let hasSlideNumberField = Boolean(rec.hasSlideNumberField)
      for (const seg of rawSegments) {
        if (!seg || typeof seg !== 'object' || Array.isArray(seg)) continue
        const sr = seg as Record<string, unknown>
        if (sr.fieldType === 'slidenum') hasSlideNumberField = true
        const style =
          sr.style && typeof sr.style === 'object' && !Array.isArray(sr.style)
            ? (sr.style as Record<string, unknown>)
            : sr
        const segText = typeof sr.text === 'string' ? sr.text : ''
        const segColor = normalizeHex6(style.color)
        runs.push({
          text: segText,
          ...(typeof style.fontFamily === 'string' && style.fontFamily.trim()
            ? { fontFamily: style.fontFamily.trim() }
            : {}),
          ...(typeof style.fontSize === 'number' && Number.isFinite(style.fontSize)
            ? { fontSize: style.fontSize }
            : {}),
          ...(segColor ? { color: segColor } : {}),
          ...(typeof style.bold === 'boolean' ? { bold: style.bold } : {})
        })
      }

      const fontFamily =
        (typeof rec.fontFamily === 'string' && rec.fontFamily.trim()) ||
        (typeof textStyle?.fontFamily === 'string' && textStyle.fontFamily.trim()) ||
        runs.find((r) => r.fontFamily)?.fontFamily ||
        undefined
      const fontSize =
        typeof rec.fontSize === 'number' && Number.isFinite(rec.fontSize)
          ? rec.fontSize
          : typeof textStyle?.fontSize === 'number' && Number.isFinite(textStyle.fontSize)
            ? textStyle.fontSize
            : runs.find((r) => r.fontSize !== undefined)?.fontSize
      const bold =
        typeof rec.bold === 'boolean'
          ? rec.bold
          : typeof textStyle?.bold === 'boolean'
            ? textStyle.bold
            : runs.find((r) => r.bold !== undefined)?.bold
      const color =
        normalizeHex6(rec.color) ??
        normalizeHex6(textStyle?.color) ??
        runs.find((r) => r.color)?.color
      const fillColor = normalizeHex6(rec.fillColor) ?? normalizeHex6(shapeStyle?.fillColor)
      const strokeColor = normalizeHex6(rec.strokeColor) ?? normalizeHex6(shapeStyle?.strokeColor)
      const locks =
        rec.locks && typeof rec.locks === 'object' && !Array.isArray(rec.locks)
          ? (rec.locks as DeckSlideElementModel['locks'])
          : undefined

      elements.push({
        id: typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `el_${slideIndex + 1}_${eIdx + 1}`,
        type: typeof rec.type === 'string' && rec.type.trim() ? rec.type.trim() : 'text',
        ...(typeof rec.name === 'string' && rec.name.trim() ? { name: rec.name.trim() } : {}),
        ...(typeof rec.placeholderType === 'string' && rec.placeholderType.trim()
          ? { placeholderType: rec.placeholderType.trim() }
          : {}),
        x: typeof rec.x === 'number' && Number.isFinite(rec.x) ? rec.x : 0,
        y: typeof rec.y === 'number' && Number.isFinite(rec.y) ? rec.y : 0,
        width: typeof rec.width === 'number' && Number.isFinite(rec.width) ? rec.width : 0,
        height: typeof rec.height === 'number' && Number.isFinite(rec.height) ? rec.height : 0,
        ...(typeof rec.text === 'string' ? { text: rec.text } : {}),
        ...(fontFamily ? { fontFamily } : {}),
        ...(fontSize !== undefined ? { fontSize } : {}),
        ...(bold !== undefined ? { bold } : {}),
        ...(color ? { color } : {}),
        ...(fillColor ? { fillColor } : {}),
        ...(strokeColor ? { strokeColor } : {}),
        ...(hasSlideNumberField ? { hasSlideNumberField: true } : {}),
        ...(rec.protected === true || rec.railwiseProtected === true ? { protected: true } : {}),
        ...(locks ? { locks } : {}),
        ...(runs.length > 0 ? { runs } : {})
      })
    }

    out.push({
      slideId,
      slideIndex,
      width,
      height,
      ...(backgroundColor ? { backgroundColor } : {}),
      ...(s.hidden === true ? { hidden: true } : {}),
      elements
    })
  }
  return out
}

function isSlideTitleElement(el: DeckSlideElementModel, slide: DeckSlideModel): boolean {
  if (el.placeholderType === 'title' || el.placeholderType === 'ctrTitle') return true
  if (el.name && /(?:^|\b|_|-)(?:title|heading|header|标题|主标题)(?:$|\b|_|-)/i.test(el.name)) {
    return Boolean(el.text?.trim())
  }
  if ((el.type === 'text' || el.type === 'shape') && el.text?.trim()) {
    const topBand = el.y <= slide.height * 0.28
    const size = el.fontSize ?? 18
    if (topBand && size >= 22) return true
  }
  return false
}

function findPrimaryTitleElement(slide: DeckSlideModel): DeckSlideElementModel | null {
  const explicit = slide.elements.find(
    (el) => (el.placeholderType === 'title' || el.placeholderType === 'ctrTitle') && el.text?.trim()
  )
  if (explicit) return explicit
  const named = slide.elements.find(
    (el) => el.name && /(?:title|标题)/i.test(el.name) && el.text?.trim() && el.y <= slide.height * 0.4
  )
  if (named) return named
  const candidates = slide.elements
    .filter((el) => el.text?.trim() && el.y <= slide.height * 0.3 && (el.fontSize ?? 0) >= 20)
    .sort((a, b) => (b.fontSize ?? 0) - (a.fontSize ?? 0) || a.y - b.y)
  return candidates[0] ?? null
}

function slideHasSlideNumber(slide: DeckSlideModel): boolean {
  const expectedNum = String(slide.slideIndex + 1)
  return slide.elements.some((el) => {
    if (el.hasSlideNumberField || el.placeholderType === 'sldNum') return true
    if (el.name && /(?:slide\s*num|page\s*num|页码)/i.test(el.name)) return true
    const txt = el.text?.trim() ?? ''
    if (!txt) return false
    const inFooterBand = el.y >= slide.height * 0.82
    if (inFooterBand && (txt === expectedNum || new RegExp(`^\\s*${expectedNum}\\s*(?:/\\s*\\d+)?\\s*$`).test(txt))) {
      return true
    }
    return false
  })
}

function estimateTextOverflowRatio(el: DeckSlideElementModel): number {
  const text = el.text?.trim() ?? ''
  if (!text || el.width <= 0 || el.height <= 0) return 0
  const fontSizePt = el.fontSize ?? 16
  const fontSizePx = fontSizePt * (96 / 72)
  const lineHeightPx = fontSizePx * 1.25
  const effectiveWidth = Math.max(20, el.width - 12)
  const paragraphs = text.split(/\r?\n/)
  let totalLines = 0
  for (const para of paragraphs) {
    if (!para) {
      totalLines += 1
      continue
    }
    let lineWidth = 0
    for (const ch of para) {
      const code = ch.codePointAt(0) ?? 0
      const isWide = code > 0x2e7f
      lineWidth += isWide ? fontSizePx * 1.0 : fontSizePx * 0.56
    }
    totalLines += Math.max(1, Math.ceil(lineWidth / effectiveWidth))
  }
  const requiredHeight = totalLines * lineHeightPx
  return requiredHeight / el.height
}

export function auditDeckConsistency(
  slides: readonly DeckSlideModel[],
  options: {
    maxFontFamilies?: number
    marginPx?: number
    requireSlideNumbers?: boolean
    minBodyContrast?: number
    minLargeContrast?: number
  } = {}
): DeckConsistencyAuditResult {
  const maxFontFamilies = options.maxFontFamilies ?? 2
  const marginPx = options.marginPx ?? 32
  const requireSlideNumbers = options.requireSlideNumbers ?? true
  const minBodyContrast = options.minBodyContrast ?? 4.5
  const minLargeContrast = options.minLargeContrast ?? 3.0

  const issues: DeckConsistencyIssue[] = []
  let issueSeq = 0
  const pushIssue = (issue: Omit<DeckConsistencyIssue, 'id'>): void => {
    issueSeq += 1
    issues.push({ id: `audit_${issueSeq}`, ...issue })
  }

  const fontCounts = new Map<string, number>()
  const fontSlides = new Map<string, Set<number>>()
  const titleFontCounts = new Map<string, number>()
  const bodyFontCounts = new Map<string, number>()
  const titleSizes: number[] = []
  const titleXs: number[] = []
  const titleYs: number[] = []
  const bodySizes: number[] = []
  const titleElementsBySlide = new Map<number, DeckSlideElementModel | null>()

  // Pass 1: Collect deck-wide typography and layout statistics
  for (const slide of slides) {
    const titleEl = findPrimaryTitleElement(slide)
    titleElementsBySlide.set(slide.slideIndex, titleEl)
    const isContentSlide = slides.length <= 2 || slide.slideIndex > 0
    if (titleEl && isContentSlide) {
      if (titleEl.fontSize !== undefined) titleSizes.push(titleEl.fontSize)
      titleXs.push(titleEl.x)
      titleYs.push(titleEl.y)
      if (titleEl.fontFamily) {
        titleFontCounts.set(titleEl.fontFamily, (titleFontCounts.get(titleEl.fontFamily) ?? 0) + 1)
      }
    }
    for (const el of slide.elements) {
      const fonts = new Set<string>()
      if (el.fontFamily) fonts.add(el.fontFamily)
      for (const run of el.runs ?? []) {
        if (run.fontFamily) fonts.add(run.fontFamily)
      }
      for (const font of fonts) {
        fontCounts.set(font, (fontCounts.get(font) ?? 0) + 1)
        const seen = fontSlides.get(font) ?? new Set<number>()
        seen.add(slide.slideIndex)
        fontSlides.set(font, seen)
      }
      if (el !== titleEl && el.text?.trim() && !el.hasSlideNumberField) {
        if (el.fontFamily) {
          bodyFontCounts.set(el.fontFamily, (bodyFontCounts.get(el.fontFamily) ?? 0) + 1)
        }
        if (el.fontSize !== undefined) bodySizes.push(el.fontSize)
      }
    }
  }

  const pickDominant = (counts: Map<string, number>): string | null => {
    let best: string | null = null
    let max = -1
    for (const [k, v] of counts.entries()) {
      if (v > max || (v === max && best !== null && k < best)) {
        best = k
        max = v
      }
    }
    return best
  }

  const dominantFont = pickDominant(fontCounts)
  const dominantTitleFont = pickDominant(titleFontCounts) ?? dominantFont
  const dominantBodyFont = pickDominant(bodyFontCounts) ?? dominantFont
  const medianTitleSize = medianNumber(titleSizes)
  const medianTitleX = medianNumber(titleXs)
  const medianTitleY = medianNumber(titleYs)
  const medianBodySize = medianNumber(bodySizes)

  // Check 1: Font family sprawl
  const distinctFontFamilies = [...fontCounts.keys()].sort((a, b) => (fontCounts.get(b)! - fontCounts.get(a)!) || a.localeCompare(b))
  if (distinctFontFamilies.length > maxFontFamilies) {
    const outlierFonts = distinctFontFamilies.slice(maxFontFamilies)
    for (const outlier of outlierFonts) {
      const affectedSlides = [...(fontSlides.get(outlier) ?? [])].sort((a, b) => a - b)
      pushIssue({
        severity: 'warning',
        category: 'font-family-sprawl',
        slideIndex: affectedSlides[0] ?? 0,
        message: `Font family sprawl: deck uses ${distinctFontFamilies.length} fonts (limit ${maxFontFamilies}); outlier font "${outlier}" appears on slides ${affectedSlides.map((i) => i + 1).join(', ')}.`,
        currentValue: outlier,
        recommendedValue: dominantBodyFont ?? distinctFontFamilies[0]
      })
    }
  }

  // Pass 2: Per-slide consistency checks
  for (const slide of slides) {
    const titleEl = titleElementsBySlide.get(slide.slideIndex) ?? null
    const isContentSlide = slide.slideIndex > 0

    // Check 2: Missing title on content slides
    if (isContentSlide && !titleEl) {
      pushIssue({
        severity: 'warning',
        category: 'missing-title',
        slideIndex: slide.slideIndex,
        slideId: slide.slideId,
        message: `Slide ${slide.slideIndex + 1} is missing a clear title element.`
      })
    }

    // Check 3: Title size & position drift
    if (titleEl && (slides.length <= 2 || isContentSlide)) {
      if (medianTitleSize !== null && titleEl.fontSize !== undefined && Math.abs(titleEl.fontSize - medianTitleSize) >= 2) {
        pushIssue({
          severity: 'warning',
          category: 'title-size-drift',
          slideIndex: slide.slideIndex,
          slideId: slide.slideId,
          elementId: titleEl.id,
          message: `Slide ${slide.slideIndex + 1} title font size (${titleEl.fontSize}pt) drifts from deck median (${medianTitleSize}pt).`,
          currentValue: titleEl.fontSize,
          recommendedValue: medianTitleSize
        })
      }
      if (
        medianTitleX !== null &&
        medianTitleY !== null &&
        (Math.abs(titleEl.x - medianTitleX) >= 12 || Math.abs(titleEl.y - medianTitleY) >= 12)
      ) {
        pushIssue({
          severity: 'warning',
          category: 'title-position-drift',
          slideIndex: slide.slideIndex,
          slideId: slide.slideId,
          elementId: titleEl.id,
          message: `Slide ${slide.slideIndex + 1} title position (${Math.round(titleEl.x)}, ${Math.round(titleEl.y)}) drifts from deck median (${Math.round(medianTitleX)}, ${Math.round(medianTitleY)}).`,
          currentValue: `${Math.round(titleEl.x)},${Math.round(titleEl.y)}`,
          recommendedValue: `${Math.round(medianTitleX)},${Math.round(medianTitleY)}`
        })
      }
    }

    // Check 4: Missing slide number on content slides
    if (requireSlideNumbers && isContentSlide && !slideHasSlideNumber(slide)) {
      pushIssue({
        severity: 'info',
        category: 'missing-slide-number',
        slideIndex: slide.slideIndex,
        slideId: slide.slideId,
        message: `Slide ${slide.slideIndex + 1} is missing a slide number indicator.`
      })
    }

    // Check 5 & 6: Overflow risk and contrast ratio per element
    const slideBg = slide.backgroundColor ?? 'FFFFFF'
    for (const el of slide.elements) {
      const right = el.x + el.width
      const bottom = el.y + el.height
      if (el.width > 0 && el.height > 0) {
        const outsideCanvas = el.x < 0 || el.y < 0 || right > slide.width || bottom > slide.height
        const violatesTextMargin =
          Boolean(el.text?.trim()) &&
          !el.hasSlideNumberField &&
          (el.x < marginPx || right > slide.width - marginPx || el.y < marginPx * 0.5 || bottom > slide.height - marginPx * 0.5)
        if (outsideCanvas) {
          pushIssue({
            severity: 'error',
            category: 'bounds-overflow-risk',
            slideIndex: slide.slideIndex,
            slideId: slide.slideId,
            elementId: el.id,
            message: `Element "${el.name || el.id}" on slide ${slide.slideIndex + 1} extends beyond slide bounds (${slide.width}×${slide.height}).`,
            currentValue: `${Math.round(el.x)},${Math.round(el.y)},${Math.round(right)},${Math.round(bottom)}`,
            recommendedValue: `Within ${marginPx}px margin`
          })
        } else if (violatesTextMargin) {
          pushIssue({
            severity: 'warning',
            category: 'bounds-overflow-risk',
            slideIndex: slide.slideIndex,
            slideId: slide.slideId,
            elementId: el.id,
            message: `Text element "${el.name || el.id}" on slide ${slide.slideIndex + 1} encroaches on the ${marginPx}px safe margin.`,
            currentValue: `x=${Math.round(el.x)}, right=${Math.round(right)}`,
            recommendedValue: `[${marginPx}, ${slide.width - marginPx}]`
          })
        }
      }

      if (el.text?.trim() && el.width > 0 && el.height > 0) {
        const ratio = estimateTextOverflowRatio(el)
        if (ratio > 1.15) {
          pushIssue({
            severity: ratio > 1.5 ? 'error' : 'warning',
            category: 'text-overflow-risk',
            slideIndex: slide.slideIndex,
            slideId: slide.slideId,
            elementId: el.id,
            message: `Text in "${el.name || el.id}" on slide ${slide.slideIndex + 1} is estimated to overflow its box (${Math.round(ratio * 100)}% of box height).`,
            currentValue: `${Math.round(ratio * 100)}%`,
            recommendedValue: '≤100% (reduce font size or expand box height)'
          })
        }
      }

      if (el.text?.trim()) {
        const fg = el.color ?? '1E293B'
        const bg = el.fillColor ?? slideBg
        const contrast = wcagContrastRatio(fg, bg)
        const fontSize = el.fontSize ?? 16
        const isLarge = fontSize >= 24 || (fontSize >= 18.67 && Boolean(el.bold))
        const required = isLarge ? minLargeContrast : minBodyContrast
        if (contrast < required) {
          pushIssue({
            severity: contrast < 2.5 ? 'error' : 'warning',
            category: 'low-contrast',
            slideIndex: slide.slideIndex,
            slideId: slide.slideId,
            elementId: el.id,
            message: `Low text contrast on slide ${slide.slideIndex + 1} ("${el.name || el.id}"): #${fg} on #${bg} has ratio ${contrast.toFixed(2)}:1 (minimum ${required}:1).`,
            currentValue: Number(contrast.toFixed(2)),
            recommendedValue: required
          })
        }
      }
    }
  }

  const issueCountsByCategory: Record<string, number> = {}
  for (const issue of issues) {
    issueCountsByCategory[issue.category] = (issueCountsByCategory[issue.category] ?? 0) + 1
  }

  const penalty = issues.reduce(
    (sum, item) => sum + (item.severity === 'error' ? 12 : item.severity === 'warning' ? 5 : 2),
    0
  )
  const score = Math.max(0, 100 - penalty)

  const recommendedTitleFont = dominantTitleFont ?? 'Microsoft YaHei'
  const recommendedBodyFont = dominantBodyFont ?? recommendedTitleFont
  const recommendedTitleSize = Math.round(medianTitleSize ?? 28)
  const recommendedBodySize = Math.round(medianBodySize ?? 16)
  const recommendedStyle = {
    titleFont: recommendedTitleFont,
    titleSize: recommendedTitleSize,
    titleColor: '#0F172A',
    bodyFont: recommendedBodyFont,
    bodySize: recommendedBodySize,
    bodyColor: '#1E293B',
    accentColor: '#1E3A5F',
    marginPx
  }

  const slidesByCategory = new Map<DeckConsistencyIssueCategory, Set<number>>()
  for (const issue of issues) {
    const set = slidesByCategory.get(issue.category) ?? new Set<number>()
    set.add(issue.slideIndex)
    slidesByCategory.set(issue.category, set)
  }

  const steps: DeckConsistencyAuditResult['fixPlan']['steps'] = []
  if (slidesByCategory.has('low-contrast')) {
    const targetSlides = [...slidesByCategory.get('low-contrast')!].sort((a, b) => a - b)
    steps.push({
      priority: 'high',
      category: 'low-contrast',
      targetSlides,
      action: `Harmonize title/body text colors to high-contrast #0F172A / #1E293B (WCAG AA compliant).`,
      toolCallHint: PPTX_APPLY_DECK_STYLE_TOOL_NAME
    })
  }
  if (slidesByCategory.has('bounds-overflow-risk') || slidesByCategory.has('text-overflow-risk')) {
    const targetSlides = [
      ...new Set([
        ...(slidesByCategory.get('bounds-overflow-risk') ?? []),
        ...(slidesByCategory.get('text-overflow-risk') ?? [])
      ])
    ].sort((a, b) => a - b)
    steps.push({
      priority: 'high',
      category: slidesByCategory.has('bounds-overflow-risk') ? 'bounds-overflow-risk' : 'text-overflow-risk',
      targetSlides,
      action: `Clamp elements within ${marginPx}px safe margins and adjust overflowing text boxes.`,
      toolCallHint: PPTX_APPLY_DECK_STYLE_TOOL_NAME
    })
  }
  if (
    slidesByCategory.has('font-family-sprawl') ||
    slidesByCategory.has('title-size-drift') ||
    slidesByCategory.has('title-position-drift')
  ) {
    const targetSlides = [
      ...new Set([
        ...(slidesByCategory.get('font-family-sprawl') ?? []),
        ...(slidesByCategory.get('title-size-drift') ?? []),
        ...(slidesByCategory.get('title-position-drift') ?? [])
      ])
    ].sort((a, b) => a - b)
    steps.push({
      priority: 'medium',
      category: slidesByCategory.has('font-family-sprawl')
        ? 'font-family-sprawl'
        : slidesByCategory.has('title-size-drift')
          ? 'title-size-drift'
          : 'title-position-drift',
      targetSlides,
      action: `Unify deck typography to title "${recommendedTitleFont}" ${recommendedTitleSize}pt and body "${recommendedBodyFont}" ${recommendedBodySize}pt with aligned headers.`,
      toolCallHint: PPTX_APPLY_DECK_STYLE_TOOL_NAME
    })
  }
  if (slidesByCategory.has('missing-title')) {
    steps.push({
      priority: 'medium',
      category: 'missing-title',
      targetSlides: [...slidesByCategory.get('missing-title')!].sort((a, b) => a - b),
      action: 'Add concise section titles to untitled content slides.',
      toolCallHint: PPTX_PROPOSE_OPERATIONS_TOOL_NAME
    })
  }
  if (slidesByCategory.has('missing-slide-number')) {
    steps.push({
      priority: 'low',
      category: 'missing-slide-number',
      targetSlides: [...slidesByCategory.get('missing-slide-number')!].sort((a, b) => a - b),
      action: 'Add consistent slide number footers on content slides.',
      toolCallHint: PPTX_PROPOSE_OPERATIONS_TOOL_NAME
    })
  }

  const fontFamilyCounts: Record<string, number> = {}
  for (const font of distinctFontFamilies) {
    fontFamilyCounts[font] = fontCounts.get(font)!
  }

  return {
    slideCount: slides.length,
    metrics: {
      distinctFontFamilies,
      fontFamilyCounts,
      dominantTitleFont,
      dominantTitleSize: medianTitleSize,
      dominantTitlePosition:
        medianTitleX !== null && medianTitleY !== null
          ? { x: Math.round(medianTitleX), y: Math.round(medianTitleY) }
          : null,
      dominantBodyFont,
      dominantBodySize: medianBodySize,
      issueCountsByCategory,
      score
    },
    issues,
    fixPlan: {
      summary:
        issues.length === 0
          ? `Deck consistency audit passed across ${slides.length} slides (score 100/100).`
          : `Found ${issues.length} consistency issue(s) across ${slides.length} slides (score ${score}/100); generated ${steps.length} remediation step(s).`,
      recommendedStyle,
      steps
    }
  }
}

export type DeckStyleSlideUpdates = {
  slideIndex: number
  slideId: string
  updates: Array<{ elementId: string; patch: Record<string, unknown> }>
}

function isProtectedElementModel(el: DeckSlideElementModel): boolean {
  return Boolean(el.protected || el.locks?.noSelect)
}

export function applyDeckStyleToSlides(
  slides: readonly DeckSlideModel[],
  style: DeckStyleSpec,
  options: { slideIndexes?: readonly number[]; skipCoverSlide?: boolean } = {}
): {
  targetSlideIndexes: number[]
  updatesBySlide: DeckStyleSlideUpdates[]
  affectedElementCount: number
} {
  const indexFilter = options.slideIndexes?.length ? new Set(options.slideIndexes) : null
  const targetSlides = slides.filter((slide) => {
    if (options.skipCoverSlide && slide.slideIndex === 0) return false
    if (indexFilter && !indexFilter.has(slide.slideIndex)) return false
    return true
  })

  const updatesBySlide: DeckStyleSlideUpdates[] = []
  let affectedElementCount = 0

  for (const slide of targetSlides) {
    const titleEl = findPrimaryTitleElement(slide)
    const slideUpdates: Array<{ elementId: string; patch: Record<string, unknown> }> = []

    for (const el of slide.elements) {
      if (isProtectedElementModel(el)) continue
      const patch: Record<string, unknown> = {}
      const isTitle = el === titleEl || isSlideTitleElement(el, slide)
      const hasText = Boolean(el.text?.trim() || el.type === 'text')

      if (hasText && !el.locks?.noTextEdit) {
        const textStyle: Record<string, unknown> = {}
        if (isTitle) {
          if (style.titleFont) textStyle.fontFamily = style.titleFont
          if (style.titleSize !== undefined) textStyle.fontSize = style.titleSize
          if (style.titleColor) textStyle.color = `#${style.titleColor}`
        } else if (!el.hasSlideNumberField) {
          if (style.bodyFont) textStyle.fontFamily = style.bodyFont
          if (style.bodySize !== undefined) textStyle.fontSize = style.bodySize
          if (style.bodyColor) textStyle.color = `#${style.bodyColor}`
        }
        if (Object.keys(textStyle).length > 0) {
          patch.textStyle = textStyle
        }
      }

      // Accent harmonization for decorative shapes, divider lines, and non-white filled bars
      if (style.accentColor) {
        const isAccentCandidate =
          el.type === 'line' ||
          (el.type === 'shape' &&
            ((el.fillColor && el.fillColor !== 'FFFFFF' && el.fillColor !== 'F8FAFC') ||
              (el.name && /(?:accent|divider|bar|header|badge|装饰|分割|强调)/i.test(el.name))))
        if (isAccentCandidate) {
          patch.shapeStyle =
            el.type === 'line'
              ? { strokeColor: `#${style.accentColor}` }
              : { fillColor: `#${style.accentColor}`, ...(el.strokeColor ? { strokeColor: `#${style.accentColor}` } : {}) }
        }
      }

      // Margin clamping & title header alignment
      if (style.margins && !el.locks?.noMove && !el.locks?.noResize && el.width > 0 && el.height > 0) {
        const { left, right, top, bottom } = style.margins
        const maxWidth = Math.max(40, slide.width - left - right)
        const maxHeight = Math.max(24, slide.height - top - bottom)
        let nextX = el.x
        let nextY = el.y
        let nextW = el.width
        let nextH = el.height

        if (isTitle && style.alignTitles) {
          nextX = left
          nextY = top
          nextW = Math.min(el.width, maxWidth)
        } else if (!el.hasSlideNumberField) {
          if (nextX < left) nextX = left
          if (nextY < top) nextY = top
          if (nextX + nextW > slide.width - right) {
            if (nextW <= maxWidth) {
              nextX = Math.max(left, slide.width - right - nextW)
            } else {
              nextX = left
              nextW = maxWidth
            }
          }
          if (nextY + nextH > slide.height - bottom) {
            if (nextH <= maxHeight) {
              nextY = Math.max(top, slide.height - bottom - nextH)
            } else {
              nextY = top
              nextH = maxHeight
            }
          }
        }

        if (nextX !== el.x) patch.x = Math.round(nextX)
        if (nextY !== el.y) patch.y = Math.round(nextY)
        if (nextW !== el.width) patch.width = Math.round(nextW)
        if (nextH !== el.height) patch.height = Math.round(nextH)
      }

      if (Object.keys(patch).length > 0) {
        slideUpdates.push({ elementId: el.id, patch })
      }
    }

    if (slideUpdates.length > 0) {
      updatesBySlide.push({
        slideIndex: slide.slideIndex,
        slideId: slide.slideId,
        updates: slideUpdates
      })
      affectedElementCount += slideUpdates.length
    }
  }

  return {
    targetSlideIndexes: targetSlides.map((s) => s.slideIndex),
    updatesBySlide,
    affectedElementCount
  }
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function patchRunRPrXml(
  rPrXml: string,
  style: { fontFamily?: string; fontSize?: number; color?: string }
): string {
  const isSelfClosing = /\/>$/.test(rPrXml)
  let openTag = isSelfClosing ? `${rPrXml.slice(0, -2)}>` : rPrXml.slice(0, rPrXml.indexOf('>') + 1)
  let inner = isSelfClosing ? '' : rPrXml.slice(rPrXml.indexOf('>') + 1, rPrXml.lastIndexOf('</a:rPr>'))

  if (style.fontSize !== undefined) {
    const szHundredths = Math.round(style.fontSize * 100)
    if (/\bsz="\d+"/.test(openTag)) {
      openTag = openTag.replace(/\bsz="\d+"/, `sz="${szHundredths}"`)
    } else {
      openTag = openTag.replace(/>$/, ` sz="${szHundredths}">`)
    }
  }
  if (style.color) {
    const cleanHex = style.color.replace(/^#/, '').toUpperCase()
    const fillXml = `<a:solidFill><a:srgbClr val="${cleanHex}"/></a:solidFill>`
    if (/<a:solidFill\b[\s\S]*?<\/a:solidFill>/i.test(inner)) {
      inner = inner.replace(/<a:solidFill\b[\s\S]*?<\/a:solidFill>/i, fillXml)
    } else {
      inner = `${fillXml}${inner}`
    }
  }
  if (style.fontFamily) {
    const safeFont = escapeXmlAttr(style.fontFamily)
    if (/<a:latin\b[^>]*\/>/i.test(inner)) {
      inner = inner.replace(/<a:latin\b[^>]*\/>/i, `<a:latin typeface="${safeFont}"/>`)
    } else {
      inner = `${inner}<a:latin typeface="${safeFont}"/>`
    }
    if (/<a:ea\b[^>]*\/>/i.test(inner)) {
      inner = inner.replace(/<a:ea\b[^>]*\/>/i, `<a:ea typeface="${safeFont}"/>`)
    } else {
      inner = `${inner}<a:ea typeface="${safeFont}"/>`
    }
  }
  return `${openTag}${inner}</a:rPr>`
}

function applyUpdatesToSlideXml(
  xml: string,
  updatesById: ReadonlyMap<string, Record<string, unknown>>
): string {
  return xml.replace(/<p:(sp|cxnSp)\b[\s\S]*?<\/p:\1>/g, (block) => {
    const cNvPrTag = block.match(/<p:cNvPr\b[^>]*\/?>/i)?.[0] ?? ''
    const id = xmlAttr(cNvPrTag, 'id')
    if (!id) return block
    const patch = updatesById.get(id)
    if (!patch) return block

    let next = block

    // Update geometry (<a:off> and <a:ext>) inside <p:spPr>
    if (
      typeof patch.x === 'number' ||
      typeof patch.y === 'number' ||
      typeof patch.width === 'number' ||
      typeof patch.height === 'number'
    ) {
      next = next.replace(/<a:xfrm\b[\s\S]*?<\/a:xfrm>/i, (xfrm) => {
        let updatedXfrm = xfrm
        if (typeof patch.x === 'number') {
          updatedXfrm = updatedXfrm.replace(/(<a:off\b[^>]*\bx=")-?\d+(")/i, `$1${Math.round(patch.x * EMU_PER_PX)}$2`)
        }
        if (typeof patch.y === 'number') {
          updatedXfrm = updatedXfrm.replace(/(<a:off\b[^>]*\by=")-?\d+(")/i, `$1${Math.round(patch.y * EMU_PER_PX)}$2`)
        }
        if (typeof patch.width === 'number') {
          updatedXfrm = updatedXfrm.replace(/(<a:ext\b[^>]*\bcx=")-?\d+(")/i, `$1${Math.round(patch.width * EMU_PER_PX)}$2`)
        }
        if (typeof patch.height === 'number') {
          updatedXfrm = updatedXfrm.replace(/(<a:ext\b[^>]*\bcy=")-?\d+(")/i, `$1${Math.round(patch.height * EMU_PER_PX)}$2`)
        }
        return updatedXfrm
      })
    }

    // Update textStyle across all text runs in this shape
    if (patch.textStyle && typeof patch.textStyle === 'object') {
      const ts = patch.textStyle as { fontFamily?: string; fontSize?: number; color?: string }
      next = next.replace(/<a:r\b[\s\S]*?<\/a:r>/g, (runBlock) => {
        const rPrRe = /<a:rPr\b[^>]*\/>|<a:rPr\b[^>]*>[\s\S]*?<\/a:rPr>/i
        if (rPrRe.test(runBlock)) {
          return runBlock.replace(rPrRe, (rPr) => patchRunRPrXml(rPr, ts))
        }
        const created = patchRunRPrXml('<a:rPr lang="zh-CN"/>', ts)
        return runBlock.replace(/<a:r\b[^>]*>/i, (open) => `${open}${created}`)
      })
    }

    // Update shapeStyle fill/stroke color
    if (patch.shapeStyle && typeof patch.shapeStyle === 'object') {
      const ss = patch.shapeStyle as { fillColor?: string; strokeColor?: string }
      if (ss.fillColor) {
        const cleanHex = ss.fillColor.replace(/^#/, '').toUpperCase()
        next = next.replace(/<p:spPr\b[\s\S]*?<\/p:spPr>/i, (spPr) => {
          if (/<a:solidFill\b[\s\S]*?<\/a:solidFill>/i.test(spPr)) {
            return spPr.replace(
              /<a:solidFill\b[\s\S]*?<\/a:solidFill>/i,
              `<a:solidFill><a:srgbClr val="${cleanHex}"/></a:solidFill>`
            )
          }
          return spPr.replace(/<\/p:spPr>/i, `<a:solidFill><a:srgbClr val="${cleanHex}"/></a:solidFill></p:spPr>`)
        })
      }
      if (ss.strokeColor) {
        const cleanHex = ss.strokeColor.replace(/^#/, '').toUpperCase()
        next = next.replace(/<a:ln\b[\s\S]*?<\/a:ln>/i, (ln) => {
          if (/<a:solidFill\b[\s\S]*?<\/a:solidFill>/i.test(ln)) {
            return ln.replace(
              /<a:solidFill\b[\s\S]*?<\/a:solidFill>/i,
              `<a:solidFill><a:srgbClr val="${cleanHex}"/></a:solidFill>`
            )
          }
          return ln.replace(/<\/a:ln>/i, `<a:solidFill><a:srgbClr val="${cleanHex}"/></a:solidFill></a:ln>`)
        })
      }
    }

    return next
  })
}

async function resolveDeckSlidesForTool(
  args: Record<string, unknown>,
  context: Parameters<LocalTool['execute']>[1]
): Promise<{
  slides: DeckSlideModel[]
  sourceBytes?: Buffer
  sourcePath?: string
  slideParts?: string[]
}> {
  const defaultWidth = typeof args.slide_width === 'number' && args.slide_width > 0 ? args.slide_width : 1280
  const defaultHeight = typeof args.slide_height === 'number' && args.slide_height > 0 ? args.slide_height : 720

  if (Array.isArray(args.slides) && args.slides.length > 0) {
    return {
      slides: normalizeStructuredSlideInput(args.slides, defaultWidth, defaultHeight)
    }
  }

  const rawPath = typeof args.pptx_path === 'string' ? args.pptx_path.trim() : ''
  if (rawPath) {
    const resolved = await resolveWorkspacePath(rawPath, context)
    const info = await lstat(resolved.absolutePath)
    if (info.isSymbolicLink() || !info.isFile() || info.size <= 0 || info.size > MAX_PPTX_DECK_BYTES) {
      throw new Error('unsafe_path: pptx_path must be a regular PPTX file within the workspace')
    }
    if (extname(resolved.absolutePath).toLowerCase() !== '.pptx') {
      throw new Error('invalid_input: pptx_path must point to a .pptx file')
    }
    const bytes = await readFile(resolved.absolutePath)
    const parsed = await parsePptxBufferToDeckSlides(bytes)
    return {
      slides: parsed.slides,
      sourceBytes: bytes,
      sourcePath: resolved.absolutePath,
      slideParts: parsed.slideParts
    }
  }

  // Fallback: locate active document PPTX inside `.workwise/design/assets/<documentId>/`
  const active = context.guiPptx
  if (active?.documentId && /^[A-Za-z0-9_-]{1,160}$/.test(active.documentId)) {
    const candidates = [
      join('.workwise', 'design', 'assets', active.documentId, 'source.pptx')
    ]
    for (const relCandidate of candidates) {
      try {
        const resolved = await resolveWorkspacePath(relCandidate, context)
        const info = await lstat(resolved.absolutePath)
        if (!info.isSymbolicLink() && info.isFile() && info.size > 0 && info.size <= MAX_PPTX_DECK_BYTES) {
          const bytes = await readFile(resolved.absolutePath)
          const parsed = await parsePptxBufferToDeckSlides(bytes)
          return {
            slides: parsed.slides,
            sourceBytes: bytes,
            sourcePath: resolved.absolutePath,
            slideParts: parsed.slideParts
          }
        }
      } catch {
        // Continue trying fallbacks
      }
    }
  }

  throw new Error('invalid_input: provide either slides or pptx_path to inspect the presentation deck')
}

async function writeFileAtomically(targetPath: string, data: Uint8Array): Promise<void> {
  const tempPath = join(dirname(targetPath), `.${basename(targetPath)}.${randomUUID().slice(0, 8)}.tmp`)
  await writeFile(tempPath, data)
  try {
    await rename(tempPath, targetPath)
  } catch (err) {
    await unlink(tempPath).catch(() => undefined)
    throw err
  }
}

function parseMarginsInput(raw: unknown): DeckStyleSpec['margins'] | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return { left: raw, right: raw, top: raw, bottom: raw }
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>
    const readSide = (val: unknown, fallback: number): number =>
      typeof val === 'number' && Number.isFinite(val) && val >= 0 ? val : fallback
    const left = readSide(rec.left, 48)
    const right = readSide(rec.right, left)
    const top = readSide(rec.top, 36)
    const bottom = readSide(rec.bottom, top)
    return { left, right, top, bottom }
  }
  throw new Error('invalid_input: margins must be a non-negative number or { left, right, top, bottom } object')
}

function createPptxAuditDeckConsistencyTool(): LocalTool {
  return LocalToolHost.defineTool({
    name: PPTX_AUDIT_DECK_CONSISTENCY_TOOL_NAME,
    description:
      'Audit all slides in a PPTX presentation for visual and typographic consistency: font family sprawl, ' +
      'title size/position drift, text/bounds overflow risks, missing slide titles/numbers, and WCAG color contrast issues. ' +
      'Returns structured diagnostics, health score, and an actionable fix plan compatible with pptx_apply_deck_style.',
    toolKind: 'tool_call',
    inputSchema: {
      type: 'object',
      properties: {
        pptx_path: {
          type: 'string',
          description: 'Optional workspace-relative path to a .pptx file to audit.'
        },
        slides: {
          type: 'array',
          description: 'Optional structured slide array from the live viewer when auditing in-memory slides.',
          items: { type: 'object', additionalProperties: true }
        },
        slide_width: { type: 'number', description: 'Slide width in px (default 1280).' },
        slide_height: { type: 'number', description: 'Slide height in px (default 720).' },
        max_font_families: { type: 'integer', minimum: 1, description: 'Maximum distinct font families before flagging sprawl (default 2).' },
        margin_px: { type: 'number', minimum: 0, description: 'Safe margin threshold in px (default 32).' },
        require_slide_numbers: { type: 'boolean', description: 'Flag content slides missing slide numbers (default true).' }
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

      const { slides } = await resolveDeckSlidesForTool(args, context)
      const audit = auditDeckConsistency(slides, {
        ...(typeof args.max_font_families === 'number' && args.max_font_families >= 1
          ? { maxFontFamilies: Math.floor(args.max_font_families) }
          : {}),
        ...(typeof args.margin_px === 'number' && args.margin_px >= 0 ? { marginPx: args.margin_px } : {}),
        ...(typeof args.require_slide_numbers === 'boolean'
          ? { requireSlideNumbers: args.require_slide_numbers }
          : {})
      })

      return {
        output: {
          ok: true,
          documentId: active.documentId,
          ...audit
        }
      }
    })
  })
}

function createPptxApplyDeckStyleTool(): LocalTool {
  return LocalToolHost.defineTool({
    name: PPTX_APPLY_DECK_STYLE_TOOL_NAME,
    description:
      'Harmonize title font/size/color, body font/size/color, accent color, and safe margins across all or selected slides ' +
      'in one atomic deck-wide operation. Produces a structured multi-slide style proposal and optionally writes the ' +
      'harmonized OOXML package atomically when pptx_path is provided.',
    toolKind: 'tool_call',
    inputSchema: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: 'Concise user-facing description of the deck style harmonization.' },
        pptx_path: { type: 'string', description: 'Optional workspace-relative path to a .pptx file.' },
        output_path: { type: 'string', description: 'Optional workspace-relative output path when writing an updated .pptx.' },
        write_to_file: { type: 'boolean', description: 'When pptx_path is given, atomically persist harmonized OOXML (default false unless output_path is set).' },
        slides: {
          type: 'array',
          description: 'Optional structured slide array from the live viewer.',
          items: { type: 'object', additionalProperties: true }
        },
        slide_indexes: {
          type: 'array',
          items: { type: 'integer', minimum: 0 },
          description: 'Optional 0-based slide indexes to target; defaults to all slides.'
        },
        skip_cover_slide: { type: 'boolean', description: 'Skip slide 0 (cover slide) during harmonization.' },
        title_font: { type: 'string', description: 'Unified title font family.' },
        title_size: { type: 'number', description: 'Unified title font size in pt.' },
        title_color: { type: 'string', description: 'Unified title hex color (e.g. #0F172A).' },
        body_font: { type: 'string', description: 'Unified body font family.' },
        body_size: { type: 'number', description: 'Unified body font size in pt.' },
        body_color: { type: 'string', description: 'Unified body hex color (e.g. #1E293B).' },
        accent_color: { type: 'string', description: 'Unified accent hex color for bars/shapes/lines.' },
        margins: {
          description: 'Safe margins in px (uniform number or { left, right, top, bottom }).'
        },
        align_titles: { type: 'boolean', description: 'Align all targeted slide titles to the top-left safe margin.' }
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

      const style: DeckStyleSpec = {}
      if (typeof args.title_font === 'string' && args.title_font.trim()) style.titleFont = args.title_font.trim()
      if (args.title_size !== undefined) {
        if (typeof args.title_size !== 'number' || !Number.isFinite(args.title_size) || args.title_size <= 0) {
          throw new Error('invalid_input: title_size must be a positive number')
        }
        style.titleSize = args.title_size
      }
      if (args.title_color !== undefined) {
        const hex = normalizeHex6(args.title_color)
        if (!hex) throw new Error('invalid_input: title_color must be a 6-digit hex color')
        style.titleColor = hex
      }
      if (typeof args.body_font === 'string' && args.body_font.trim()) style.bodyFont = args.body_font.trim()
      if (args.body_size !== undefined) {
        if (typeof args.body_size !== 'number' || !Number.isFinite(args.body_size) || args.body_size <= 0) {
          throw new Error('invalid_input: body_size must be a positive number')
        }
        style.bodySize = args.body_size
      }
      if (args.body_color !== undefined) {
        const hex = normalizeHex6(args.body_color)
        if (!hex) throw new Error('invalid_input: body_color must be a 6-digit hex color')
        style.bodyColor = hex
      }
      if (args.accent_color !== undefined) {
        const hex = normalizeHex6(args.accent_color)
        if (!hex) throw new Error('invalid_input: accent_color must be a 6-digit hex color')
        style.accentColor = hex
      }
      const margins = parseMarginsInput(args.margins)
      if (margins) style.margins = margins
      if (typeof args.align_titles === 'boolean') style.alignTitles = args.align_titles

      if (
        !style.titleFont &&
        style.titleSize === undefined &&
        !style.titleColor &&
        !style.bodyFont &&
        style.bodySize === undefined &&
        !style.bodyColor &&
        !style.accentColor &&
        !style.margins
      ) {
        throw new Error(
          'invalid_input: provide at least one style option (title_font, title_size, title_color, body_font, body_size, body_color, accent_color, or margins)'
        )
      }

      const slideIndexes = Array.isArray(args.slide_indexes)
        ? args.slide_indexes.map((v, i) => {
            if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) {
              throw new Error(`invalid_input: slide_indexes[${i}] must be a non-negative integer`)
            }
            return v
          })
        : undefined

      const { slides, sourceBytes, sourcePath, slideParts } = await resolveDeckSlidesForTool(args, context)
      const applied = applyDeckStyleToSlides(slides, style, {
        ...(slideIndexes ? { slideIndexes } : {}),
        skipCoverSlide: Boolean(args.skip_cover_slide)
      })

      let writtenPath: string | undefined
      const shouldWrite = Boolean(args.write_to_file === true || (typeof args.output_path === 'string' && args.output_path.trim()))
      if (shouldWrite && sourceBytes && slideParts) {
        const destPath =
          typeof args.output_path === 'string' && args.output_path.trim()
            ? (await resolveWorkspacePath(args.output_path.trim(), context)).absolutePath
            : sourcePath
        if (!destPath || extname(destPath).toLowerCase() !== '.pptx') {
          throw new Error('invalid_input: destination path must end with .pptx')
        }
        const zip = await JSZip.loadAsync(sourceBytes)
        for (const slideEntry of applied.updatesBySlide) {
          const partPath = slideParts[slideEntry.slideIndex]
          if (!partPath) continue
          const originalXml = await zip.file(partPath)?.async('string')
          if (!originalXml) continue
          const patchMap = new Map(slideEntry.updates.map((u) => [u.elementId, u.patch]))
          zip.file(partPath, applyUpdatesToSlideXml(originalXml, patchMap))
        }
        const nextBytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
        await writeFileAtomically(destPath, nextBytes)
        writtenPath = destPath
      }

      const summary =
        typeof args.summary === 'string' && args.summary.trim()
          ? args.summary.trim()
          : `Apply unified deck style across ${applied.updatesBySlide.length} slide(s) (${applied.affectedElementCount} element(s))`

      const activeSlideUpdates =
        applied.updatesBySlide.find((s) => s.slideIndex === active.slideIndex || s.slideId === active.slideId)?.updates ?? []

      return {
        output: {
          ok: true,
          status: writtenPath ? 'applied_deck_style_file' : 'pending_pptx_deck_style',
          message: writtenPath
            ? `Applied unified deck style to ${applied.affectedElementCount} element(s) across ${applied.updatesBySlide.length} slide(s) and saved to ${basename(writtenPath)}.`
            : `Prepared atomic deck style harmonization (${applied.affectedElementCount} element(s) across ${applied.updatesBySlide.length} slide(s)).`,
          ...(writtenPath ? { outputPath: writtenPath } : {}),
          deckStyleOperation: {
            schema: 'workwise.pptx.deck_style',
            version: 1,
            documentId: active.documentId,
            revision: active.revision,
            summary,
            style,
            targetSlideIndexes: applied.targetSlideIndexes,
            affectedSlides: applied.updatesBySlide.length,
            affectedElementCount: applied.affectedElementCount,
            updatesBySlide: applied.updatesBySlide
          },
          ...(activeSlideUpdates.length > 0
            ? {
                pptxProposal: {
                  schema: 'workwise.pptx.proposal',
                  version: 1,
                  documentId: active.documentId,
                  slideId: active.slideId,
                  slideIndex: active.slideIndex,
                  revision: active.revision,
                  summary,
                  updates: activeSlideUpdates,
                  additions: [],
                  deletions: [],
                  slideOps: []
                }
              }
            : {})
        }
      }
    })
  })
}
