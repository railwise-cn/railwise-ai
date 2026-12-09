import type { WriteEditorSelectionState } from '../components/write/WriteMarkdownEditor'

export type DesignWriteInsertionResult =
  | { ok: true; content: string }
  | { ok: false; reason: 'stale_selection' }

export type LinkedDesignFigureOptions = {
  docId: string
  page?: string
  caption: string
  markdownPath: string
}

export type SyncLinkedDesignFiguresOptions = {
  page?: string
  updatedCaption?: string
}

export type SyncLinkedDesignFiguresResult = {
  content: string
  updatedCount: number
}

function sanitizeRefToken(value: string): string {
  return value
    .replace(/-->/g, '')
    .replace(/[\r\n\t\s]+/g, '_')
    .trim()
}

function formatFigureAlt(caption: string): string {
  const cleaned = caption.trim().replace(/[\r\n]+/g, ' ').replaceAll(']', '\\]')
  if (!cleaned) return '图：工程示意图'
  return /^图[：:]/.test(cleaned) ? cleaned : `图：${cleaned}`
}

/**
 * Formats a linked Design figure Markdown snippet with a stable comment anchor
 * so re-exporting the same diagram can sync every occurrence automatically.
 */
export function formatLinkedDesignFigureMarkdown(options: LinkedDesignFigureOptions): string {
  const safeDocId = sanitizeRefToken(options.docId) || 'design'
  const safePage = options.page ? sanitizeRefToken(options.page) : ''
  const pagePart = safePage ? ` page=${safePage}` : ''
  const alt = formatFigureAlt(options.caption)
  return `<!-- railwise-design-ref: docId=${safeDocId}${pagePart} -->\n![${alt}](${options.markdownPath})\n`
}

const LINKED_DESIGN_FIGURE_RE =
  /(<!--\s*railwise-design-ref:\s*([^>]*?)-->)([ \t]*\r?\n)([ \t]*!\[)((?:\\.|[^\]])*)(\]\()([^)\r\n]+)(\))/g

function parseRefAttributes(attrText: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  for (const match of attrText.matchAll(/([A-Za-z0-9_-]+)=([^\s]+)/g)) {
    const key = match[1]
    const value = match[2]
    if (key && value !== undefined) attrs[key] = value
  }
  return attrs
}

/**
 * Checks whether the Markdown document already contains at least one linked
 * reference matching `docId` (and optionally `page`).
 */
export function hasLinkedDesignFigure(
  markdown: string,
  docId: string,
  page?: string
): boolean {
  const targetDocId = sanitizeRefToken(docId)
  const targetPage = page ? sanitizeRefToken(page) : undefined
  if (!targetDocId) return false
  for (const match of markdown.matchAll(LINKED_DESIGN_FIGURE_RE)) {
    const attrs = parseRefAttributes(match[2] ?? '')
    if (attrs.docId !== targetDocId) continue
    if (targetPage !== undefined && attrs.page !== targetPage) continue
    return true
  }
  return false
}

/**
 * Updates all linked figure image paths in a Markdown scheme matching `docId`
 * (and optionally `options.page`), preserving surrounding prose and comments.
 */
export function syncLinkedDesignFiguresInMarkdown(
  markdown: string,
  docId: string,
  updatedRelativePath: string,
  options?: SyncLinkedDesignFiguresOptions
): SyncLinkedDesignFiguresResult {
  const targetDocId = sanitizeRefToken(docId)
  const targetPage = options?.page ? sanitizeRefToken(options.page) : undefined
  if (!targetDocId) {
    return { content: markdown, updatedCount: 0 }
  }
  let updatedCount = 0
  const nextCaptionAlt = options?.updatedCaption !== undefined
    ? formatFigureAlt(options.updatedCaption)
    : undefined

  const content = markdown.replace(
    LINKED_DESIGN_FIGURE_RE,
    (
      full,
      commentTag: string,
      attrText: string,
      newline: string,
      imgPrefix: string,
      existingAlt: string,
      mid: string,
      _oldPath: string,
      closeParen: string
    ) => {
      const attrs = parseRefAttributes(attrText)
      if (attrs.docId !== targetDocId) return full
      if (targetPage !== undefined && attrs.page !== targetPage) return full
      updatedCount += 1
      const alt = nextCaptionAlt ?? existingAlt
      return `${commentTag}${newline}${imgPrefix}${alt}${mid}${updatedRelativePath}${closeParen}`
    }
  )

  return { content, updatedCount }
}

function markdownBlock(content: string, offset: number, reference: string): string {
  const normalizedRef = reference.replace(/\r?\n$/, '')
  const before = content.slice(0, offset).replace(/[ \t]+$/u, '')
  const after = content.slice(offset).replace(/^[ \t]+/u, '')
  const beforeSpacing = before.length > 0 && !before.endsWith('\n\n')
    ? before.endsWith('\n') ? '\n' : '\n\n'
    : ''
  const afterSpacing = after.length === 0
    ? '\n'
    : after.startsWith('\n\n')
      ? ''
      : after.startsWith('\n')
        ? '\n'
        : '\n\n'
  return `${before}${beforeSpacing}${normalizedRef}${afterSpacing}${after}`
}

/**
 * Inserts a Design image reference at the last Write caret/selection.
 * A non-empty selection is preserved and the reference is placed after its
 * paragraph. If the selection no longer matches the saved content, insertion
 * is rejected instead of writing to an unexpected location.
 */
export function insertDesignMarkdownIntoWrite(
  content: string,
  selection: WriteEditorSelectionState,
  reference: string
): DesignWriteInsertionResult {
  const range = selection.ranges[0]
  if (!range) {
    return { ok: true, content: markdownBlock(content, content.length, reference) }
  }

  const from = Math.max(0, Math.min(content.length, Math.floor(range.from)))
  const to = Math.max(from, Math.min(content.length, Math.floor(range.to)))
  if (range.text && content.slice(from, to) !== range.text) {
    return { ok: false, reason: 'stale_selection' }
  }

  if (from === to) {
    return { ok: true, content: markdownBlock(content, from, reference) }
  }

  const lineEnd = content.indexOf('\n', to)
  return {
    ok: true,
    content: markdownBlock(content, lineEnd === -1 ? content.length : lineEnd + 1, reference)
  }
}
