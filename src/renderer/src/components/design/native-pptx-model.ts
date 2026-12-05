import type { ElementUpdate, PptxElement, PptxSlide } from 'pptx-vanilla-viewer'

export type NativePptxSnapshot = {
  documentId: string
  slideId: string
  slideIndex: number
  revision: number
  selectedIds: string[]
  slide: PptxSlide
  preview: string
}

const PROTECTED_TYPES = new Set(['unknown', 'ole', 'media', 'model3d', 'contentPart', 'zoom'])
const PATCH_KEYS = new Set([
  'name', 'x', 'y', 'width', 'height', 'rotation', 'flipHorizontal', 'flipVertical',
  'opacity', 'text', 'textStyle', 'textSegments', 'paragraphIndents', 'shapeStyle',
  'tableData', 'chartData'
])
const TEXT_STYLE_KEYS = new Set(['fontFamily', 'fontSize', 'bold', 'italic', 'underline', 'strikethrough', 'color', 'align', 'vAlign', 'lineSpacing', 'lineSpacingExactPt', 'paragraphSpacingBefore', 'paragraphSpacingAfter', 'characterSpacing', 'textWrap', 'bodyInsetLeft', 'bodyInsetTop', 'bodyInsetRight', 'bodyInsetBottom'])

function patchedRunStyle(existing: Record<string, unknown> = {}, patch: Record<string, unknown>): Record<string, unknown> {
  const next = { ...existing, ...patch }
  if ('color' in patch) {
    const color = String(patch.color).replace(/^#/, '')
    if (!/^[\dA-F]{6}$/i.test(color)) throw new Error('AI text color must be a six-digit hex value.')
    Object.assign(next, { colorXml: { 'a:srgbClr': { '@_val': color.toUpperCase() } }, colorRef: undefined })
  }
  return next
}

function normalizeTextPatch(element: PptxElement, patch: Record<string, unknown>): void {
  if (Array.isArray(patch.textSegments)) {
    if (!patch.textSegments.every((segment) => segment && typeof segment.text === 'string' &&
      Object.keys(segment).every((key) => ['text', 'style'].includes(key)) &&
      (!segment.style || Object.keys(segment.style).every((key) => TEXT_STYLE_KEYS.has(key))))) throw new Error('Unsupported AI rich text property.')
    patch.textSegments = patch.textSegments.map((segment, index) => ({ ...segment, style: patchedRunStyle(element.textSegments?.[index]?.style ?? element.textStyle, segment.style ?? {}) }))
  }
  if (patch.textStyle) {
    const style = patch.textStyle as Record<string, unknown>
    if (Object.keys(style).some((key) => !TEXT_STYLE_KEYS.has(key))) throw new Error('Unsupported AI text style property.')
    patch.textStyle = patchedRunStyle(element.textStyle, style)
    if (!('textSegments' in patch) && element.textSegments) patch.textSegments = element.textSegments.map((segment: { style: Record<string, unknown> }) => ({ ...segment, style: patchedRunStyle(segment.style, style) }))
  }
  if (typeof patch.text === 'string' && !('textSegments' in patch)) {
    patch.textSegments = [{ text: patch.text, style: (patch.textStyle ?? element.textSegments?.[0]?.style ?? element.textStyle ?? {}) }]
  }
}

export function isProtectedNativeElement(element: PptxElement): boolean {
  return PROTECTED_TYPES.has(element.type) || element.locks?.noSelect === true || element.railwiseProtected === true
}

export function nativeElementEntries(elements: readonly PptxElement[], ancestors: PptxElement[] = []): Array<{ element: PptxElement; ancestors: PptxElement[] }> {
  return elements.flatMap((element) => [
    { element, ancestors },
    ...(element.type === 'group' ? nativeElementEntries(element.children, [...ancestors, element]) : [])
  ])
}

export type NativePptxSlideOp =
  | { kind: 'add'; afterIndex?: number }
  | { kind: 'delete'; index: number }
  | { kind: 'move'; from: number; to: number }

export type NativePptxProposal = {
  summary: string
  updates: ElementUpdate[]
  additions?: Array<Record<string, unknown>>
  deletions?: string[]
  slideOps?: NativePptxSlideOp[]
  snapshot: NativePptxSnapshot
}

const ADDITION_TYPES = new Set(['text', 'shape', 'line', 'image'])

function extractJsonObject(text: string): string {
  const trimmed = text.trim()
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenced ? fenced[1].trim() : trimmed
  const start = candidate.indexOf('{')
  if (start < 0) return candidate
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < candidate.length; i += 1) {
    const ch = candidate[i]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
    } else if (ch === '{') {
      depth += 1
    } else if (ch === '}') {
      depth -= 1
      if (depth === 0) return candidate.slice(start, i + 1)
    }
  }
  return candidate.slice(start)
}

export function nativePptxPrompt(request: string, snapshot: NativePptxSnapshot): string {
  const slideProperties = Object.fromEntries(Object.entries(snapshot.slide).filter(([key]) => key !== 'elements'))
  const entries = nativeElementEntries(snapshot.slide.elements)
  return [
    'You are proposing edits to the currently open RailWise AI native PPTX slide.',
    'Preferred: call the `pptx_propose_operations` tool (or `pptx_insert_image` to insert an image from workspace / generated image) with one atomic batch of changes.',
    'Fallback (only if tools are unavailable): return ONLY one JSON object: {"summary":"short description","updates":[{"elementId":"existing id","patch":{...}}],"additions":[...],"deletions":[...],"slideOps":[...]}.',
    'Omit additions, deletions, or slideOps when not needed (updates alone is preferred for modifying existing elements).',
    'Do not write files or execute commands to modify the slide directly. This is a proposal; the user reviews it before applying.',
    'All updates must target existing objects on this slide, including objects nested in groups and SmartArt. A batch is one undo step.',
    `Allowed patch keys: ${[...PATCH_KEYS].join(', ')}. Nested properties replace the full property: retain existing unrelated values.`,
    'Optional additions support type "text", "shape", "line", or "image" with x, y, width, height and optional text/textStyle/shapeStyle/name/src (base64 data:image/* for images).',
    'Optional deletions is an array of existing non-protected element ids on this slide.',
    'Optional slideOps entries support {"kind":"add","afterIndex":n}, {"kind":"delete","index":n}, or {"kind":"move","from":a,"to":b}.',
    'Do not change locked/protected objects. No external URLs, raw XML, relationship, lock or object identity changes.',
    'When changing text, update textSegments as well so the rich-text runs agree with text.',
    'For table/chart edits preserve existing structure and change only requested cells or data.',
    `Context: ${JSON.stringify({
      documentId: snapshot.documentId, slideId: snapshot.slideId, slideIndex: snapshot.slideIndex, revision: snapshot.revision,
      slide: slideProperties,
      selectedIds: snapshot.selectedIds,
      renderPreview: snapshot.preview ? { attachment: `slide-${snapshot.slideIndex + 1}.png`, mimeType: 'image/png' } : null,
      selectedObjects: snapshot.selectedIds.map((id) => entries.find((entry) => entry.element.id === id)?.element),
      objects: entries.map(({ element, ancestors }) => ({
        id: element.id, type: element.type, name: element.name, x: element.x, y: element.y,
        width: element.width, height: element.height, rotation: element.rotation, opacity: element.opacity,
        text: 'text' in element ? element.text : undefined, locks: element.locks,
        parentId: ancestors.at(-1)?.id,
        protected: isProtectedNativeElement(element) || ancestors.some(isProtectedNativeElement)
      })),
      capabilities: { update: [...PATCH_KEYS], atomicUndo: true, add: true, delete: true, slideOps: true, editProtected: false }
    })}`,
    `User request: ${request}`
  ].join('\n')
}

function preserveSourceProperties(existing: unknown, proposed: unknown): unknown {
  if (Array.isArray(existing) && Array.isArray(proposed)) {
    if (existing.length !== proposed.length) throw new Error('AI cannot change table or chart structure in a property patch.')
    return proposed.map((item, index) => preserveSourceProperties(existing[index], item))
  }
  if (existing && proposed && typeof existing === 'object' && typeof proposed === 'object' && !Array.isArray(proposed)) {
    const merged = { ...existing }
    for (const [key, value] of Object.entries(proposed)) (merged as Record<string, unknown>)[key] = preserveSourceProperties((existing as Record<string, unknown>)[key], value)
    return merged
  }
  return proposed
}

function patchNested(element: PptxElement, targetId: string, patch: Partial<PptxElement>): PptxElement {
  if (element.id === targetId) return { ...element, ...patch }
  if (element.type !== 'group') return element
  return { ...element, children: element.children.map((child: PptxElement) => patchNested(child, targetId, patch)) }
}

function safeJson(value: unknown, depth = 0, property = ''): boolean {
  if (depth > 35) return false
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value === 'string') {
    if (/(?:javascript:|<script|onerror\s*=)/i.test(value)) return false
    if (property === 'src' || property === 'dataUrl' || property === 'imageSrc') {
      return /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=\s]+$/i.test(value.trim())
    }
    return ['text', 'name', 'title', 'label'].includes(property) || !/(?:https?:|file:|data:|blob:)/i.test(value)
  }
  if (value === null || typeof value === 'boolean') return true
  if (Array.isArray(value)) return value.length <= 30_000 && value.every((item) => safeJson(item, depth + 1, property))
  if (typeof value !== 'object') return false
  return Object.entries(value).every(([key, child]) =>
    !['__proto__', 'constructor', 'prototype', 'rawXml', 'extLstXml', 'source', 'relationships', 'url', 'href', 'imagePath'].includes(key) && safeJson(child, depth + 1, key))
}

export function parseNativePptxProposal(text: string, snapshot: NativePptxSnapshot): NativePptxProposal {
  const cleaned = extractJsonObject(text)
  const proposal = JSON.parse(cleaned) as {
    summary?: unknown
    updates?: unknown
    additions?: unknown
    deletions?: unknown
    slideOps?: unknown
  }
  const rawUpdates = proposal.updates === undefined ? [] : proposal.updates
  const rawAdditions = proposal.additions === undefined ? [] : proposal.additions
  const rawDeletions = proposal.deletions === undefined ? [] : proposal.deletions
  const rawSlideOps = proposal.slideOps === undefined ? [] : proposal.slideOps
  if (
    typeof proposal.summary !== 'string' ||
    !Array.isArray(rawUpdates) ||
    !Array.isArray(rawAdditions) ||
    !Array.isArray(rawDeletions) ||
    !Array.isArray(rawSlideOps) ||
    rawUpdates.length + rawAdditions.length + rawDeletions.length + rawSlideOps.length === 0 ||
    rawUpdates.length > 1000 ||
    rawAdditions.length > 100 ||
    rawDeletions.length > 200 ||
    rawSlideOps.length > 50
  ) {
    throw new Error('AI must return a summary and a non-empty update batch.')
  }
  const entries = nativeElementEntries(snapshot.slide.elements)
  const updates = new Map<string, ElementUpdate>()
  for (const value of rawUpdates) {
    if (!value || typeof value !== 'object') throw new Error('Invalid AI update.')
    const candidate = value as { elementId?: unknown; patch?: unknown }
    const entry = entries.find((item) => item.element.id === candidate.elementId)
    const element = entry?.element
    if (!entry || !element || isProtectedNativeElement(element) || entry.ancestors.some(isProtectedNativeElement)) throw new Error('AI targeted an unavailable or protected object.')
    if (snapshot.selectedIds.length > 0 && ![element.id, ...entry.ancestors.map((parent) => parent.id)].some((id) => snapshot.selectedIds.includes(id))) throw new Error('AI targeted an object outside the selected scope.')
    const patch = candidate.patch
    if (!patch || typeof patch !== 'object' || Array.isArray(patch) || Object.keys(patch).length === 0 || !safeJson(patch)) {
      throw new Error('AI returned an unsafe or empty patch.')
    }
    if (Object.keys(patch).some((key) => !PATCH_KEYS.has(key))) throw new Error('AI returned an unsupported property.')
    const locks = Object.assign({}, ...entry.ancestors.map((parent) => parent.locks ?? {}), element.locks ?? {})
    const blocked = (locks.noMove && ('x' in patch || 'y' in patch)) ||
      (locks.noResize && ('width' in patch || 'height' in patch)) ||
      (locks.noRotation && 'rotation' in patch) ||
      (locks.noTextEdit && ['text', 'textStyle', 'textSegments', 'tableData'].some((key) => key in patch))
    if (blocked) throw new Error('AI attempted to change a locked property.')
    for (const key of ['x', 'y', 'width', 'height', 'rotation', 'opacity']) {
      const value = (patch as Record<string, unknown>)[key]
      if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) throw new Error(`Invalid ${key}.`)
    }
    const geometry = patch as { width?: number; height?: number; opacity?: number }
    if ((geometry.width !== undefined && geometry.width <= 0) || (geometry.height !== undefined && geometry.height <= 0) ||
      (geometry.opacity !== undefined && (geometry.opacity < 0 || geometry.opacity > 1))) throw new Error('AI returned invalid geometry or opacity.')
    const retainedPatch = { ...patch } as Record<string, unknown>
    normalizeTextPatch(element, retainedPatch)
    for (const key of ['tableData', 'chartData', 'textStyle', 'shapeStyle']) {
      if (key in retainedPatch && key !== 'textStyle') retainedPatch[key] = preserveSourceProperties(element[key], retainedPatch[key])
    }
    if ('shapeStyle' in retainedPatch && 'fillColor' in (retainedPatch.shapeStyle as object)) Object.assign(retainedPatch.shapeStyle as object, { fillColorXml: undefined, fillColorRef: undefined })
    const root = entry.ancestors[0] ?? element
    const prior = updates.get(root.id)
    if (entry.ancestors.length === 0) {
      updates.set(root.id, { slideId: snapshot.slideId, elementId: root.id, patch: { ...prior?.patch, ...retainedPatch } })
    } else {
      const updatedRoot = patchNested({ ...root, ...prior?.patch }, element.id, retainedPatch)
      updates.set(root.id, { slideId: snapshot.slideId, elementId: root.id, patch: { ...prior?.patch, children: updatedRoot.children } })
    }
  }

  const additions: Array<Record<string, unknown>> = []
  for (const rawAdd of rawAdditions) {
    if (!rawAdd || typeof rawAdd !== 'object' || Array.isArray(rawAdd) || !safeJson(rawAdd)) {
      throw new Error('AI returned an invalid or unsafe element addition.')
    }
    const item = rawAdd as Record<string, unknown>
    const type = typeof item.type === 'string' ? item.type : ''
    if (!ADDITION_TYPES.has(type)) {
      throw new Error(`Unsupported AI addition type: ${type || 'unknown'}.`)
    }
    for (const key of ['x', 'y', 'width', 'height']) {
      const num = item[key]
      if (typeof num !== 'number' || !Number.isFinite(num)) throw new Error(`Invalid addition ${key}.`)
    }
    if ((item.width as number) <= 0 || (item.height as number) <= 0) {
      throw new Error('AI addition must have positive width and height.')
    }
    const added: Record<string, unknown> = {
      ...item,
      id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `ai-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      rotation: typeof item.rotation === 'number' && Number.isFinite(item.rotation) ? item.rotation : 0
    }
    if (typeof added.text === 'string' && !('textSegments' in added)) {
      added.textSegments = [{ text: added.text, style: (added.textStyle && typeof added.textStyle === 'object' ? added.textStyle : {}) }]
    }
    if (type === 'image') {
      const dataUrl = typeof added.src === 'string'
        ? added.src
        : typeof added.dataUrl === 'string'
          ? added.dataUrl
          : typeof added.imageSrc === 'string'
            ? added.imageSrc
            : ''
      if (!dataUrl || !/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=\s]+$/i.test(dataUrl.trim())) {
        throw new Error('Image addition requires a valid base64 data:image/* src.')
      }
      added.src = dataUrl.trim()
      delete added.imageSrc
      delete added.dataUrl
    }
    additions.push(added)
  }

  const deletions: string[] = []
  for (const rawId of rawDeletions) {
    if (typeof rawId !== 'string' || !rawId.trim()) throw new Error('Invalid AI deletion id.')
    const entry = entries.find((item) => item.element.id === rawId)
    if (!entry || isProtectedNativeElement(entry.element) || entry.ancestors.some(isProtectedNativeElement)) {
      throw new Error('AI attempted to delete an unavailable or protected object.')
    }
    if (snapshot.selectedIds.length > 0 && ![entry.element.id, ...entry.ancestors.map((p) => p.id)].some((id) => snapshot.selectedIds.includes(id))) {
      throw new Error('AI attempted to delete an object outside the selected scope.')
    }
    const locks = Object.assign({}, ...entry.ancestors.map((parent) => parent.locks ?? {}), entry.element.locks ?? {})
    if (locks.noSelect || locks.noMove || locks.noResize) {
      throw new Error('AI attempted to delete a locked object.')
    }
    if (!deletions.includes(rawId)) deletions.push(rawId)
  }

  const slideOps: NativePptxSlideOp[] = []
  for (const rawOp of rawSlideOps) {
    if (!rawOp || typeof rawOp !== 'object' || Array.isArray(rawOp)) {
      throw new Error('Invalid AI slide operation.')
    }
    const op = rawOp as Record<string, unknown>
    if (op.kind === 'add') {
      const afterIndex = op.afterIndex === undefined ? undefined : Number(op.afterIndex)
      if (afterIndex !== undefined && (!Number.isInteger(afterIndex) || afterIndex < 0)) {
        throw new Error('Invalid slideOps add afterIndex.')
      }
      slideOps.push({ kind: 'add', ...(afterIndex !== undefined ? { afterIndex } : {}) })
    } else if (op.kind === 'delete') {
      const index = Number(op.index)
      if (!Number.isInteger(index) || index < 0) throw new Error('Invalid slideOps delete index.')
      slideOps.push({ kind: 'delete', index })
    } else if (op.kind === 'move') {
      const from = Number(op.from)
      const to = Number(op.to)
      if (!Number.isInteger(from) || from < 0 || !Number.isInteger(to) || to < 0) {
        throw new Error('Invalid slideOps move indices.')
      }
      slideOps.push({ kind: 'move', from, to })
    } else {
      throw new Error('Unsupported AI slide operation kind.')
    }
  }

  return {
    summary: proposal.summary,
    updates: [...updates.values()],
    ...(additions.length > 0 ? { additions } : {}),
    ...(deletions.length > 0 ? { deletions } : {}),
    ...(slideOps.length > 0 ? { slideOps } : {}),
    snapshot
  }
}

/**
 * Extract and merge structured `pptxProposal` payloads emitted by
 * `pptx_propose_operations` / `pptx_insert_image` tool blocks in the active turn.
 */
export function extractStructuredPptxProposalJson(
  blocks: ReadonlyArray<{ kind: string; meta?: Record<string, unknown> }>,
  snapshot: NativePptxSnapshot
): string | null {
  const summaries: string[] = []
  const updates: unknown[] = []
  const additions: unknown[] = []
  const deletions: unknown[] = []
  const slideOps: unknown[] = []
  for (const block of blocks) {
    if (block.kind !== 'tool') continue
    const raw = block.meta?.pptxProposal
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const candidate = raw as Record<string, unknown>
    if (candidate.schema !== 'workwise.pptx.proposal' || candidate.version !== 1) continue
    if (candidate.documentId && candidate.documentId !== snapshot.documentId) continue
    if (candidate.slideId && candidate.slideId !== snapshot.slideId) continue
    if (typeof candidate.summary === 'string' && candidate.summary.trim()) {
      summaries.push(candidate.summary.trim())
    }
    if (Array.isArray(candidate.updates)) updates.push(...candidate.updates)
    if (Array.isArray(candidate.additions)) additions.push(...candidate.additions)
    if (Array.isArray(candidate.deletions)) deletions.push(...candidate.deletions)
    if (Array.isArray(candidate.slideOps)) slideOps.push(...candidate.slideOps)
  }
  if (updates.length + additions.length + deletions.length + slideOps.length === 0) {
    return null
  }
  return JSON.stringify({
    summary: summaries.join('；') || 'Proposed PPTX edits',
    updates,
    additions,
    deletions,
    slideOps
  })
}

function elementSignature(element: PptxElement): unknown {
  const item = element as PptxElement & { children?: PptxElement[]; chartData?: unknown; tableData?: unknown }
  const tableData = item.tableData as {
    rows?: Array<{ cells?: Array<{ text?: string; gridSpan?: number; rowSpan?: number; hMerge?: boolean; vMerge?: boolean }> }>
  } | undefined
  const chartData = item.chartData as {
    title?: string; chartType?: string; categories?: unknown; series?: Array<{ name?: string; values?: unknown }>
  } | undefined
  return {
    type: item.type,
    text: item.type === 'table' ? tableData?.rows?.map((row) => row.cells?.map((cell) => (cell.text ?? '').replace(/\r\n/g, '\n')) ?? []) : ('text' in item ? item.text?.replace(/\r\n/g, '\n') : undefined),
    table: item.type === 'table' ? tableData?.rows?.map((row) => row.cells?.map((cell) => [cell.gridSpan ?? 1, cell.rowSpan ?? 1, cell.hMerge ?? false, cell.vMerge ?? false]) ?? []) : undefined,
    chart: item.type === 'chart' && chartData ? { title: chartData.title, type: chartData.chartType, categories: chartData.categories, series: (chartData.series ?? []).map((series) => ({ name: series.name, values: series.values })) } : undefined,
    geometry: [item.x, item.y, item.width, item.height].map((value) => Math.round(value)),
    children: item.type === 'group' ? item.children?.map(elementSignature) : undefined
  }
}

/** Read back the exported bytes, rather than treating a valid ZIP as proof of preservation. */
export function assertNativePptxRoundTrip(expected: readonly PptxSlide[], actual: readonly PptxSlide[]): void {
  if (expected.length !== actual.length) throw new Error('PPTX round-trip changed the slide count.')
  for (let index = 0; index < expected.length; index += 1) {
    if (JSON.stringify(expected[index].elements.map(elementSignature)) !== JSON.stringify(actual[index].elements.map(elementSignature))) {
      throw new Error(`PPTX round-trip changed object content or geometry on slide ${index + 1}. The previous revision is retained.`)
    }
  }
}
