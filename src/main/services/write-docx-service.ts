import {
  AlignmentType,
  BorderStyle,
  BookmarkEnd,
  BookmarkStart,
  bookmarkUniqueNumericIdGen,
  Document,
  ExternalHyperlink,
  Footer,
  FootnoteReferenceRun,
  Header,
  HeadingLevel,
  ImageRun,
  InternalHyperlink,
  LevelFormat,
  Packer,
  PageBreak,
  PageNumber,
  PageOrientation,
  Paragraph,
  ShadingType,
  SimpleField,
  Table,
  TableCell,
  TableOfContents,
  TableRow,
  TextRun,
  UnderlineType,
  VerticalMergeType,
  WidthType,
  type IPropertiesOptions,
  type IRunOptions,
  type ISectionOptions
} from 'docx'
import hljs from 'highlight.js'
import JSZip from 'jszip'
import { DOMParser, XMLSerializer } from '@xmldom/xmldom'
import { AsyncLocalStorage } from 'node:async_hooks'
import { readFile } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import {
  type ExportElementStyle,
  type ExportElementType,
  type ExportPageLayout,
  type ExportStyleTemplate
} from '../../shared/write-export-templates'
import {
  A4_PAGE_HEIGHT_DXA,
  A4_PAGE_WIDTH_DXA,
  computeContentWidthDxa,
  elementStyleToParagraphOptions,
  elementStyleToRunOptions,
  pageLayoutToSectionMargin,
  resolveExportTemplate,
  resolveH4Style
} from './write-docx-styles'
import { parseMarkdownFrontmatter } from './write-document-service'
import { readWriteImageResource } from './write-image-resource'
import { createWriteMarkdownIt } from '../../shared/write-advanced-markdown'
import { buildWriteMathOmml } from './write-math-omml'
import { writeMathImageTransformation } from './write-math-image-layout'
import { assignWriteExportHeadings, resolveWriteExportLink } from './write-export-link'
import { renderWriteMathImage, renderWriteMermaidDiagrams, renderWriteSvgImage, type WriteRenderedDiagram } from './write-advanced-renderer'

type InlineToken = {
  type: string
  tag?: string
  content: string
  children?: InlineToken[]
  attrGet?: (name: string) => string | null
  attrSet?: (name: string, value: string) => void
  meta?: { id?: number; subId?: number; label?: string; checked?: boolean } | null
}

type MarkdownToken = InlineToken & {
  nesting?: number
  map?: [number, number]
  markup?: string
  info?: string
}

type ImageInfo = {
  data: Buffer
  width: number
  height: number
  extension: 'png' | 'jpg' | 'gif' | 'bmp'
}

const MAX_IMAGE_DIMENSION = 100_000
const MAX_IMAGE_PIXELS = 100_000_000
const DOCUMENT_EXTENSIONS = new Set(['.md', '.markdown', '.mdx'])

function safeImageDimension(value: number): number | null {
  return Number.isInteger(value) && value > 0 && value <= MAX_IMAGE_DIMENSION ? value : null
}

function safeImageSize(data: Buffer): { width: number; height: number } | null {
  if (data.length >= 24 && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    const width = safeImageDimension(data.readUInt32BE(16))
    const height = safeImageDimension(data.readUInt32BE(20))
    return width && height && width * height <= MAX_IMAGE_PIXELS ? { width, height } : null
  }

  if (data.length >= 10 && (data.subarray(0, 6).toString('ascii') === 'GIF87a' || data.subarray(0, 6).toString('ascii') === 'GIF89a')) {
    const width = safeImageDimension(data.readUInt16LE(6))
    const height = safeImageDimension(data.readUInt16LE(8))
    return width && height && width * height <= MAX_IMAGE_PIXELS ? { width, height } : null
  }

  if (data.length >= 26 && data.subarray(0, 2).toString('ascii') === 'BM') {
    const width = safeImageDimension(Math.abs(data.readInt32LE(18)))
    const height = safeImageDimension(Math.abs(data.readInt32LE(22)))
    return width && height && width * height <= MAX_IMAGE_PIXELS ? { width, height } : null
  }

  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return null
  const startOfFrameMarkers = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf])
  let offset = 2
  while (offset + 3 < data.length) {
    if (data[offset] !== 0xff) {
      offset += 1
      continue
    }
    while (offset < data.length && data[offset] === 0xff) offset += 1
    if (offset >= data.length) break
    const marker = data[offset]
    offset += 1
    if (marker === 0xd9 || marker === 0xda) break
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
    if (offset + 1 >= data.length) break
    const segmentLength = data.readUInt16BE(offset)
    if (segmentLength < 2 || offset + segmentLength > data.length) break
    if (startOfFrameMarkers.has(marker) && segmentLength >= 7) {
      const height = safeImageDimension(data.readUInt16BE(offset + 3))
      const width = safeImageDimension(data.readUInt16BE(offset + 5))
      return width && height && width * height <= MAX_IMAGE_PIXELS ? { width, height } : null
    }
    offset += segmentLength
  }
  return null
}

type TableCellSpec = {
  header: boolean
  children: any[]
  colSpan?: number
  rowSpan?: number
  verticalMerge?: (typeof VerticalMergeType)[keyof typeof VerticalMergeType]
}

export type ReferenceDocxMetadata = {
  headerText?: string
  asciiFont?: string
  eastAsiaFont?: string
  margins?: Partial<ExportPageLayout>
}

const COLSPAN_SENTINEL = '\uE000COLSPAN\uE000'
const LANDSCAPE_START_RE = /^<!--\s*landscape:start\s*-->$/i
const LANDSCAPE_END_RE = /^<!--\s*landscape:end\s*-->$/i
const EXPLICIT_HEADING_NUMBER_RE = /^(?:\d+(?:\.\d+)*[\s、.）)]|第[一二三四五六七八九十百\d]+[章节部分条款]|[一二三四五六七八九十]+[、.])/

/**
 * 从参考 .docx / .dotx 模板提取页眉、默认字体及页边距元数据。
 * 文件不可读或格式不合法时安全返回 null，不阻断导出。
 */
export async function extractReferenceDocxMetadata(filePath: string): Promise<ReferenceDocxMetadata | null> {
  if (!filePath || !/\.(?:docx|dotx)$/i.test(filePath.trim())) return null
  try {
    const bytes = await readFile(filePath)
    const zip = await JSZip.loadAsync(bytes)
    const result: ReferenceDocxMetadata = {}

    const headerFile = Object.keys(zip.files)
      .filter((name) => /^word\/header\d+\.xml$/i.test(name))
      .sort()[0]
    if (headerFile) {
      const headerXml = await zip.file(headerFile)?.async('string')
      if (headerXml) {
        const parsed = new DOMParser().parseFromString(headerXml, 'application/xml')
        const text = Array.from(parsed.getElementsByTagName('w:t'))
          .map((node) => node.textContent ?? '')
          .join('')
          .trim()
        if (text) result.headerText = text
      }
    }

    const stylesXml = await zip.file('word/styles.xml')?.async('string')
    if (stylesXml) {
      const parsed = new DOMParser().parseFromString(stylesXml, 'application/xml')
      const rFonts = parsed.getElementsByTagName('w:rFonts')[0]
      if (rFonts) {
        const ascii = rFonts.getAttribute('w:ascii')?.trim()
        const eastAsia = rFonts.getAttribute('w:eastAsia')?.trim()
        if (ascii) result.asciiFont = ascii
        if (eastAsia) result.eastAsiaFont = eastAsia
      }
    }

    const documentXml = await zip.file('word/document.xml')?.async('string')
    if (documentXml) {
      const parsed = new DOMParser().parseFromString(documentXml, 'application/xml')
      const pgMar = parsed.getElementsByTagName('w:pgMar')[0]
      if (pgMar) {
        const margins: Partial<ExportPageLayout> = {}
        const parseTwip = (attr: string): number | undefined => {
          const val = Number(pgMar.getAttribute(attr))
          return Number.isFinite(val) && val >= 0 && val <= 14_400 ? val : undefined
        }
        const top = parseTwip('w:top')
        const bottom = parseTwip('w:bottom')
        const left = parseTwip('w:left')
        const right = parseTwip('w:right')
        if (top !== undefined) margins.marginTop = top
        if (bottom !== undefined) margins.marginBottom = bottom
        if (left !== undefined) margins.marginLeft = left
        if (right !== undefined) margins.marginRight = right
        if (Object.keys(margins).length > 0) result.margins = margins
      }
    }

    return result
  } catch {
    return null
  }
}

type InlineState = {
  bold: boolean
  italics: boolean
  strike: boolean
  underline: boolean
  link: { href: string; children: any[] } | null
}

type ListState = {
  type: 'bullet' | 'ordered'
  level: number
  reference: string
}

const md = createWriteMarkdownIt({
  html: true,
  linkify: true,
  breaks: false
})

const CODE_COLORS: Record<string, string> = {
  'hljs-keyword': 'D73A49',
  'hljs-built_in': '005CC5',
  'hljs-type': 'D73A49',
  'hljs-literal': '005CC5',
  'hljs-string': '032F62',
  'hljs-regexp': '032F62',
  'hljs-symbol': '005CC5',
  'hljs-comment': '6A737D',
  'hljs-title': '6F42C1',
  'hljs-function': '6F42C1',
  'hljs-attr': '22863A',
  'hljs-attribute': '22863A',
  'hljs-number': '005CC5',
  'hljs-meta': 'D73A49',
  'hljs-tag': '22863A',
  'hljs-name': '22863A',
  default: '24292E'
}

function isCjk(char: string): boolean {
  return /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(char)
}

type WriteDocxRenderContext = {
  template: ExportStyleTemplate
  inlineElementType: ExportElementType
  inlineStyleOverride?: ExportElementStyle
  orientation: 'portrait' | 'landscape'
  workspaceRoot?: string
  strictImages?: boolean
  diagrams: Map<string, WriteRenderedDiagram | null>
  footnoteReferences: Set<number>
  headingBookmarks: Map<string, string>
  nextBookmarkId: ReturnType<typeof bookmarkUniqueNumericIdGen>
  orderedListCounter: number
  orderedListReferences: string[]
  headingCounters: [number, number, number, number]
  figureCounter: number
  tableCounter: number
}

/**
 * 每次导出都有独立的异步上下文。这样多个窗口或任务并发导出不同模板时，
 * 深层的 Markdown/图片异步解析不会读到另一份模板。
 */
const writeDocxRenderContext = new AsyncLocalStorage<WriteDocxRenderContext>()

function templateStyle(elementType: ExportElementType): ExportElementStyle | undefined {
  return writeDocxRenderContext.getStore()?.template.styles[elementType]
}

function activeInlineStyle(elementType?: ExportElementType): ExportElementStyle | undefined {
  const store = writeDocxRenderContext.getStore()
  if (store?.inlineStyleOverride) return store.inlineStyleOverride
  return elementType ? store?.template.styles[elementType] : undefined
}

function currentInlineElementType(): ExportElementType {
  return writeDocxRenderContext.getStore()?.inlineElementType ?? 'p'
}

function currentContentWidthDxa(): number {
  const store = writeDocxRenderContext.getStore()
  const layout = store?.template.pageLayout ?? resolveExportTemplate(undefined).pageLayout
  return computeContentWidthDxa(layout, store?.orientation ?? 'portrait')
}

/**
 * 构造一个 TextRun。若提供了 elementType 且模板上下文存在，
 * 字体/字号/颜色从模板读取；否则回退到 0.3.0 硬编码默认值。
 * options 中的同名字段会覆盖模板值（用于行内代码、链接等特殊着色）。
 */
function textRun(
  text: string,
  options: Partial<IRunOptions> = {},
  elementType?: ExportElementType
): TextRun {
  const style = activeInlineStyle(elementType)
  const templateRunOpts = style ? elementStyleToRunOptions(style) : undefined
  return new TextRun({
    text,
    font: templateRunOpts?.font ?? {
      ascii: 'Calibri',
      hAnsi: 'Calibri',
      eastAsia: 'Microsoft YaHei',
      hint: 'eastAsia'
    },
    size: templateRunOpts?.size ?? 22,
    color: templateRunOpts?.color ?? '111827',
    bold: templateRunOpts?.bold,
    italics: templateRunOpts?.italics,
    ...options
  })
}

/**
 * 构造一个 Paragraph。若提供了 elementType 且模板上下文存在，
 * spacing/alignment/indent 从模板读取；否则回退到 0.3.0 硬编码默认值。
 */
function paragraph(
  children: any[],
  options: Record<string, unknown> = {},
  elementType?: ExportElementType,
  styleOverride?: ExportElementStyle
): Paragraph {
  const style = styleOverride ?? (elementType ? templateStyle(elementType) : undefined)
  const templateParaOpts = style ? elementStyleToParagraphOptions(style) : undefined
  return new Paragraph({
    spacing: templateParaOpts?.spacing ?? { before: 80, after: 160, line: 360, lineRule: 'auto' },
    alignment: templateParaOpts?.alignment,
    indent: templateParaOpts?.indent,
    children: children.length > 0 ? children : [textRun('')],
    ...options
  })
}

async function loadImage(src: string, sourcePath: string): Promise<ImageInfo | null> {
  const resource = await readWriteImageResource({ src, sourcePath, workspaceRoot: writeDocxRenderContext.getStore()?.workspaceRoot })
  if (!resource) return null
  const extension = resource.extension
  if (extension === 'svg') {
    try {
      const rendered = await renderWriteSvgImage(resource.data.toString('utf8'))
      return rendered && safeImageSize(rendered.png) ? { data: rendered.png, width: rendered.width, height: rendered.height, extension: 'png' } : null
    } catch { return null }
  }
  if (extension === 'webp') {
    try {
      const electron = await import('electron')
      if (typeof electron.nativeImage?.createFromBuffer === 'function') {
        const nativeImg = electron.nativeImage.createFromBuffer(resource.data)
        if (!nativeImg.isEmpty()) {
          const png = nativeImg.toPNG()
          const size = safeImageSize(png)
          if (size) {
            return { data: png, width: size.width, height: size.height, extension: 'png' }
          }
        }
      }
      return null
    } catch { return null }
  }
  if (!['png', 'jpg', 'jpeg', 'gif', 'bmp'].includes(extension)) return null

  try {
    const data = resource.data
    const size = safeImageSize(data)
    if (!size) return null
    const width = size.width
    const height = size.height
    return {
      data,
      width,
      height,
      extension: extension === 'jpeg' ? 'jpg' : (extension as ImageInfo['extension'])
    }
  } catch {
    return null
  }
}

function scaledImageSize(image: ImageInfo): { width: number; height: number } {
  const maxWidth = Math.max(420, Math.round(currentContentWidthDxa() / 16))
  if (image.width <= maxWidth) return { width: image.width, height: image.height }
  const ratio = maxWidth / image.width
  return {
    width: maxWidth,
    height: Math.max(1, Math.round(image.height * ratio))
  }
}

function previousTextChar(tokens: InlineToken[], index: number): string | null {
  for (let i = index - 1; i >= 0; i -= 1) {
    const token = tokens[i]
    if (token.type === 'text' || token.type === 'code_inline') {
      return token.content ? token.content[token.content.length - 1] : null
    }
    if (token.type === 'image' || token.type === 'hardbreak') return null
  }
  return null
}

function nextTextChar(tokens: InlineToken[], index: number): string | null {
  for (let i = index + 1; i < tokens.length; i += 1) {
    const token = tokens[i]
    if (token.type === 'text' || token.type === 'code_inline') {
      return token.content ? token.content[0] : null
    }
    if (token.type === 'image' || token.type === 'hardbreak') return null
  }
  return null
}

async function parseInlineTokens(tokens: InlineToken[], sourcePath: string): Promise<any[]> {
  const output: any[] = []
  let buffer = ''
  const underlineTags: boolean[] = []
  const state: InlineState = {
    bold: false,
    italics: false,
    strike: false,
    underline: false,
    link: null
  }

  const push = (child: any): void => {
    if (state.link) {
      state.link.children.push(child)
    } else {
      output.push(child)
    }
  }

  const flush = (): void => {
    if (!buffer) return
    // 普通文本：用当前 inline 元素上下文（正文='p'，表格内='table'）读取字体/字号/颜色。
    // 注意：仅在显式加粗/斜体/删除线时传 true，不传 false 覆盖模板本身的 bold/italics 配置；
    // 非链接时不传 color 字段，否则 ...options 会覆盖模板颜色。
    push(textRun(buffer, {
      ...(state.bold ? { bold: true } : {}),
      ...(state.italics ? { italics: true } : {}),
      ...(state.strike ? { strike: true } : {}),
      ...(state.underline
        ? { underline: { type: UnderlineType.SINGLE, color: '111827' } }
        : state.link
          ? { underline: { type: UnderlineType.SINGLE, color: '0F62FE' } }
          : {}),
      // 链接强制蓝色；非链接不传 color，让模板颜色生效
      ...(state.link ? { color: '0F62FE' } : {})
    }, currentInlineElementType()))
    buffer = ''
  }

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]
    if (token.type === 'text') {
      buffer += token.content
    } else if (token.type === 'write_task_checkbox') {
      buffer += token.meta?.checked ? '☑ ' : '☐ '
    } else if (token.type === 'strong_open') {
      flush()
      state.bold = true
    } else if (token.type === 'strong_close') {
      flush()
      state.bold = false
    } else if (token.type === 'em_open') {
      flush()
      state.italics = true
    } else if (token.type === 'em_close') {
      flush()
      state.italics = false
    } else if (token.type === 's_open') {
      flush()
      state.strike = true
    } else if (token.type === 's_close') {
      flush()
      state.strike = false
    } else if (token.type === 'html_inline') {
      if (/^<u\s*>$/i.test(token.content)) {
        flush()
        underlineTags.push(true)
        state.underline = true
      } else if (/^<u(?:\s|>)/i.test(token.content) && !/\/\s*>$/.test(token.content)) {
        // An attributed HTML tag is literal source. Track its matching close so
        // it cannot consume the close of an enclosing supported underline tag.
        underlineTags.push(false)
        buffer += token.content
      } else if (underlineTags.length && /^<\/u\s*>$/i.test(token.content)) {
        if (underlineTags.pop()) {
          flush()
          state.underline = underlineTags.includes(true)
        } else buffer += token.content
      } else buffer += token.content
    } else if (token.type === 'code_inline') {
      flush()
      // 行内代码：从模板的 code 元素读取字体，保留灰底着色
      const codeStyle = templateStyle('code')
      const codeRunOpts = codeStyle ? elementStyleToRunOptions(codeStyle) : undefined
      push(textRun(token.content, {
        font: codeRunOpts?.font ?? {
          ascii: 'Consolas',
          hAnsi: 'Consolas',
          eastAsia: 'Microsoft YaHei',
          hint: 'eastAsia'
        },
        size: codeRunOpts?.size ?? 20,
        color: codeRunOpts?.color ?? '111827',
        shading: { type: ShadingType.CLEAR, fill: 'EEF2F7', color: 'auto' }
      }))
    } else if (token.type === 'math_inline') {
      flush()
      push(await buildMathRun(token.content, false))
    } else if (token.type === 'footnote_ref') {
      flush()
      const id = token.meta?.id
      if (Number.isInteger(id) && id! >= 0) {
        const noteId = id! + 1
        const bookmark = `RailWiseFootnote${noteId}`
        const seen = writeDocxRenderContext.getStore()!.footnoteReferences
        if (seen.has(noteId)) {
          // Keep repeat citations tied to the native note so manual field updates
          // follow note renumbering without updating every field when Word opens.
          const reference = new SimpleField(`NOTEREF ${bookmark} \\h \\f \\* MERGEFORMAT`)
          reference.addChildElement(textRun(String(noteId), { style: 'FootnoteReference', superScript: true }))
          push(reference)
        } else {
          seen.add(noteId)
          const bookmarkId = writeDocxRenderContext.getStore()!.nextBookmarkId()
          push(new BookmarkStart(bookmark, bookmarkId))
          push(new FootnoteReferenceRun(noteId))
          push(new BookmarkEnd(bookmarkId))
        }
      }
    } else if (token.type === 'link_open') {
      flush()
      state.link = { href: token.attrGet?.('href') ?? '', children: [] }
    } else if (token.type === 'link_close') {
      flush()
      if (state.link) {
        const context = writeDocxRenderContext.getStore()
        const href = await resolveWriteExportLink({ href: state.link.href, sourcePath, workspaceRoot: context?.workspaceRoot })
        let bookmark: string | undefined
        if (href?.startsWith('#')) {
          try { bookmark = context?.headingBookmarks.get(decodeURIComponent(href.slice(1))) } catch { /* Invalid fragments remain text. */ }
        }
        if (bookmark) output.push(new InternalHyperlink({ anchor: bookmark, children: state.link.children }))
        else if (href && !href.startsWith('#')) output.push(new ExternalHyperlink({ link: href, children: state.link.children }))
        else output.push(...state.link.children)
        state.link = null
      }
    } else if (token.type === 'image') {
      flush()
      const src = token.attrGet?.('src') ?? ''
      const alt = token.content || basename(src) || 'Image'
      const image = await loadImage(src, sourcePath)
      if (image) {
        const transformation = scaledImageSize(image)
        push(
          new ImageRun({
            type: image.extension,
            data: image.data,
            transformation,
            altText: { title: alt, description: alt, name: alt }
          })
        )
      } else {
        if (writeDocxRenderContext.getStore()?.strictImages) throw Object.assign(new Error('A document image could not be read or rendered within the authorized workspace.'), { code: 'write_export_image_unavailable' })
        push(textRun(`[Image: ${alt}]`, { italics: true, color: '9B1C1C' }))
      }
    } else if (token.type === 'softbreak') {
      const prev = previousTextChar(tokens, i)
      const next = nextTextChar(tokens, i)
      buffer += prev && next && isCjk(prev) && isCjk(next) ? '' : ' '
    } else if (token.type === 'hardbreak') {
      flush()
      push(new TextRun({ break: 1 }))
    } else if (token.children?.length) {
      flush()
      const nested = await parseInlineTokens(token.children, sourcePath)
      nested.forEach(push)
    }
  }

  flush()
  return output
}

function codeColor(className: string): string {
  for (const cls of className.split(/\s+/)) {
    if (CODE_COLORS[cls]) return CODE_COLORS[cls]
  }
  return CODE_COLORS.default
}

export function decodeHtmlEntities(value: string): string {
  const named: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }
  // Decode one layer only: source code such as "&quot;" must remain literal.
  return value.replace(/&(?:#([0-9]+)|#[xX]([0-9a-fA-F]+)|(lt|gt|amp|quot|apos));/g, (entity, decimal: string | undefined, hex: string | undefined, name: string | undefined) => {
    if (name) return named[name]
    const point = Number.parseInt(hex ?? decimal ?? '', hex ? 16 : 10)
    // Reject invalid Unicode and XML text characters before constructing a run.
    const valid = point === 9 || point === 10 || point === 13
      || (point >= 0x20 && point <= 0xd7ff)
      || (point >= 0xe000 && point <= 0xfffd)
      || (point >= 0x10000 && point <= 0x10ffff)
    return Number.isSafeInteger(point) && valid ? String.fromCodePoint(point) : entity
  })
}

function highlightedCodeRuns(code: string, language: string): TextRun[] {
  let html = ''
  try {
    html = language && hljs.getLanguage(language)
      ? hljs.highlight(code, { language }).value
      : hljs.highlightAuto(code).value
  } catch {
    html = code.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  }

  // 代码块字体从模板 code 元素读取（颜色保留语法高亮色表，与模板正交）
  const codeStyle = templateStyle('code')
  const codeRunOpts = codeStyle ? elementStyleToRunOptions(codeStyle) : undefined
  const codeFont = codeRunOpts?.font ?? { ascii: 'Consolas', hAnsi: 'Consolas', eastAsia: 'Microsoft YaHei', hint: 'eastAsia' as const }
  const codeSize = codeRunOpts?.size ?? 19

  const runs: TextRun[] = []
  const colors: string[] = []
  const pattern = /<span class="([^"]+)">|<\/span>|([^<]+)/g
  for (const match of html.matchAll(pattern)) {
    if (match[1]) { colors.push(codeColor(match[1])); continue }
    if (match[0] === '</span>') { colors.pop(); continue }
    const color = colors.at(-1) ?? CODE_COLORS.default
    const text = decodeHtmlEntities(match[2] ?? '')
    const lines = text.split('\n')
    lines.forEach((line, index) => {
      if (line) {
        runs.push(textRun(line, {
          font: codeFont,
          size: codeSize,
          color,
          shading: { type: ShadingType.CLEAR, fill: 'F3F4F6', color: 'auto' }
        }))
      }
      if (index < lines.length - 1) {
        runs.push(new TextRun({ break: 1 }))
      }
    })
  }

  return runs.length > 0 ? runs : [textRun(code, { font: codeFont, size: codeSize })]
}

async function parseTable(tokens: MarkdownToken[], startIndex: number, sourcePath: string): Promise<{
  table: Table
  nextIndex: number
}> {
  const context = writeDocxRenderContext.getStore()
  if (!context) return parseTableInner(tokens, startIndex, sourcePath)
  return writeDocxRenderContext.run(
    { ...context, inlineElementType: 'table' },
    () => parseTableInner(tokens, startIndex, sourcePath)
  )
}

function buildTableFromRows(rowCells: TableCellSpec[][]): Table {
  const context = writeDocxRenderContext.getStore()
  const threeLine = context?.template.threeLineTable === true
  const maxCellCount = Math.max(
    1,
    ...rowCells.map((cells) => cells.reduce((sum, c) => sum + Math.max(1, c.colSpan ?? 1), 0))
  )
  const contentWidthDxa = currentContentWidthDxa()
  const colWeights = Array.from({ length: maxCellCount }, (_, colIdx) => {
    let maxWeight = 4
    for (const cells of rowCells) {
      let cursor = 0
      for (const cell of cells) {
        const span = Math.max(1, cell.colSpan ?? 1)
        if (colIdx >= cursor && colIdx < cursor + span) {
          const textLen = cell.children.reduce((acc, child) => {
            const raw = (child as unknown as { root?: Array<{ root?: unknown[] }> })
            const jsonLen = JSON.stringify(raw)?.length ?? 0
            return acc + Math.max(1, Math.min(80, Math.round(jsonLen / 18)))
          }, 0)
          const perColWeight = Math.ceil(textLen / span)
          if (perColWeight > maxWeight) maxWeight = perColWeight
          break
        }
        cursor += span
      }
    }
    return Math.max(4, Math.min(40, maxWeight))
  })
  const totalWeight = colWeights.reduce((sum, w) => sum + w, 0) || maxCellCount
  const minColWidth = Math.min(720, Math.floor(contentWidthDxa / maxCellCount))
  const columnWidths = colWeights.map((w) => Math.max(minColWidth, Math.round((w / totalWeight) * contentWidthDxa)))
  const widthSum = columnWidths.reduce((sum, w) => sum + w, 0)
  if (widthSum !== contentWidthDxa && columnWidths.length > 0) {
    columnWidths[columnWidths.length - 1] = Math.max(
      minColWidth,
      columnWidths[columnWidths.length - 1]! + (contentWidthDxa - widthSum)
    )
  }

  const tableStyle = templateStyle('table')
  const tableParagraphOptions = tableStyle
    ? elementStyleToParagraphOptions(tableStyle)
    : undefined

  const rows: TableRow[] = []
  rowCells.forEach((cells, rowIdx) => {
    const isHeaderRow = cells.length > 0 && cells.every((cell) => cell.header)
    const spanTotal = cells.reduce((sum, c) => sum + Math.max(1, c.colSpan ?? 1), 0)
    const paddedCells: TableCellSpec[] = spanTotal < maxCellCount
      ? [
          ...cells,
          ...Array.from({ length: maxCellCount - spanTotal }, () => ({
            header: isHeaderRow,
            children: []
          }))
        ]
      : cells

    let gridCol = 0
    rows.push(
      new TableRow({
        tableHeader: isHeaderRow,
        children: paddedCells.map((cell) => {
          const span = Math.max(1, cell.colSpan ?? 1)
          let cellWidth = 0
          for (let offset = 0; offset < span; offset += 1) {
            cellWidth += columnWidths[gridCol + offset] ?? Math.round(contentWidthDxa / maxCellCount)
          }
          gridCol += span
          const headerCellBorders = threeLine && (isHeaderRow || rowIdx === 0)
            ? {
                top: { style: BorderStyle.SINGLE, size: 12, color: '1E293B' },
                bottom: { style: BorderStyle.SINGLE, size: 6, color: '1E293B' },
                left: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
                right: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' }
              }
            : undefined

          return new TableCell({
            width: { size: cellWidth, type: WidthType.DXA },
            ...(span > 1 ? { columnSpan: span } : {}),
            ...(cell.verticalMerge ? { verticalMerge: cell.verticalMerge } : {}),
            ...(headerCellBorders ? { borders: headerCellBorders } : {}),
            shading: cell.header && !threeLine
              ? { type: ShadingType.CLEAR, fill: 'F3F6FA', color: 'auto' }
              : undefined,
            margins: { top: 90, bottom: 90, left: 120, right: 120 },
            children: [
              // 表格单元格：从模板 table 元素读取字体/字号/行距
              paragraph(cell.children, {
                alignment: cell.header
                  ? AlignmentType.CENTER
                  : (tableParagraphOptions?.alignment ?? AlignmentType.LEFT),
                spacing: tableParagraphOptions?.spacing ??
                  { before: 0, after: 0, line: 300, lineRule: 'auto' },
                indent: tableParagraphOptions?.indent
              }, 'table')
            ]
          })
        })
      })
    )
  })

  const borders = threeLine
    ? {
        top: { style: BorderStyle.SINGLE, size: 12, color: '1E293B' },
        bottom: { style: BorderStyle.SINGLE, size: 12, color: '1E293B' },
        left: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
        right: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
        insideVertical: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
        insideHorizontal: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' }
      }
    : {
        top: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' },
        bottom: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' },
        left: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' },
        right: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' },
        insideVertical: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' },
        insideHorizontal: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' }
      }

  return new Table({
    rows,
    columnWidths,
    width: { size: contentWidthDxa, type: WidthType.DXA },
    borders
  })
}

async function parseTableInner(tokens: MarkdownToken[], startIndex: number, sourcePath: string): Promise<{
  table: Table
  nextIndex: number
}> {
  const rowCells: TableCellSpec[][] = []
  let i = startIndex + 1
  let currentCells: TableCellSpec[] = []

  while (i < tokens.length && tokens[i].type !== 'table_close') {
    const token = tokens[i]
    if (token.type === 'tr_open') {
      currentCells = []
      i += 1
      continue
    }
    if (token.type === 'tr_close') {
      if (currentCells.length > 0) {
        rowCells.push(currentCells)
      }
      i += 1
      continue
    }
    if (token.type === 'th_open' || token.type === 'td_open') {
      const header = token.type === 'th_open'
      const closeType = header ? 'th_close' : 'td_close'
      let inlineToken: MarkdownToken | null = null
      let cursor = i + 1
      while (cursor < tokens.length && tokens[cursor].type !== closeType) {
        if (tokens[cursor].type === 'inline') inlineToken = tokens[cursor]
        cursor += 1
      }
      const rawText = inlinePlainText(inlineToken ?? undefined).trim()
      if (rawText === COLSPAN_SENTINEL && currentCells.length > 0) {
        const previous = currentCells[currentCells.length - 1]!
        previous.colSpan = (previous.colSpan ?? 1) + 1
      } else {
        const cellChildren = inlineToken?.children
          ? await parseInlineTokens(inlineToken.children, sourcePath)
          : []
        currentCells.push({ header, children: cellChildren, colSpan: 1 })
      }
      i = cursor + 1
      continue
    }
    i += 1
  }

  return {
    table: buildTableFromRows(rowCells),
    nextIndex: i + 1
  }
}

function tryParseSafeHtmlTable(rawHtml: string): Table | null {
  const trimmed = rawHtml.trim()
  if (!/^<table\b[^>]*>[\s\S]*<\/table>$/i.test(trimmed)) return null
  // 严格安全守卫：含脚本/事件/外链图片等危险标签时退回安全源码渲染
  if (/<(?:script|iframe|object|embed|svg|img|style|link|meta)\b|\bon[a-z]+\s*=/i.test(trimmed)) {
    return null
  }
  const rowMatches = [...trimmed.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)]
  if (rowMatches.length === 0) return null

  type GridEntry = {
    header: boolean
    text: string
    colSpan: number
    verticalMerge?: (typeof VerticalMergeType)[keyof typeof VerticalMergeType]
    isPlaceholder?: boolean
  }
  const grid: Array<Array<GridEntry | null>> = []
  const parseSpan = (attrs: string, name: 'colspan' | 'rowspan'): number => {
    const match = attrs.match(new RegExp(`\\b${name}\\s*=\\s*(?:"(\\d+)"|'(\\d+)'|(\\d+))`, 'i'))
    const value = Number(match?.[1] ?? match?.[2] ?? match?.[3] ?? 1)
    return Number.isInteger(value) && value >= 1 ? Math.min(value, 30) : 1
  }
  const stripCellHtml = (inner: string): string =>
    decodeHtmlEntities(inner.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')).trim()

  rowMatches.forEach((rowMatch, rowIndex) => {
    if (!grid[rowIndex]) grid[rowIndex] = []
    let colCursor = 0
    const cellMatches = [...rowMatch[1].matchAll(/<(th|td)\b([^>]*)>([\s\S]*?)<\/\1>/gi)]
    for (const cellMatch of cellMatches) {
      while (grid[rowIndex]![colCursor]) colCursor += 1
      const header = cellMatch[1].toLowerCase() === 'th'
      const attrs = cellMatch[2] ?? ''
      const colSpan = parseSpan(attrs, 'colspan')
      const rowSpan = parseSpan(attrs, 'rowspan')
      const text = stripCellHtml(cellMatch[3] ?? '')

      grid[rowIndex]![colCursor] = {
        header,
        text,
        colSpan,
        ...(rowSpan > 1 ? { verticalMerge: VerticalMergeType.RESTART } : {})
      }
      for (let c = 1; c < colSpan; c += 1) {
        grid[rowIndex]![colCursor + c] = { header, text: '', colSpan: 1, isPlaceholder: true }
      }
      for (let r = 1; r < rowSpan; r += 1) {
        if (!grid[rowIndex + r]) grid[rowIndex + r] = []
        grid[rowIndex + r]![colCursor] = {
          header,
          text: '',
          colSpan,
          verticalMerge: VerticalMergeType.CONTINUE
        }
        for (let c = 1; c < colSpan; c += 1) {
          grid[rowIndex + r]![colCursor + c] = { header, text: '', colSpan: 1, isPlaceholder: true }
        }
      }
      colCursor += colSpan
    }
  })

  const rowCells: TableCellSpec[][] = grid
    .map((row) =>
      row
        .filter((cell): cell is GridEntry => Boolean(cell) && !cell?.isPlaceholder)
        .map((cell) => ({
          header: cell.header,
          colSpan: cell.colSpan,
          verticalMerge: cell.verticalMerge,
          children: cell.text
            ? cell.text.split('\n').flatMap((line, idx, arr) =>
                idx < arr.length - 1
                  ? [textRun(line, cell.header ? { bold: true } : {}, 'table'), new TextRun({ break: 1 })]
                  : [textRun(line, cell.header ? { bold: true } : {}, 'table')]
              )
            : []
        }))
    )
    .filter((row) => row.length > 0)

  if (rowCells.length === 0) return null
  const context = writeDocxRenderContext.getStore()
  if (!context) return buildTableFromRows(rowCells)
  return writeDocxRenderContext.run({ ...context, inlineElementType: 'table' }, () => buildTableFromRows(rowCells))
}

function headingLevel(tag = 'h1'): (typeof HeadingLevel)[keyof typeof HeadingLevel] {
  if (tag === 'h2') return HeadingLevel.HEADING_2
  if (tag === 'h3') return HeadingLevel.HEADING_3
  if (tag === 'h4') return HeadingLevel.HEADING_4
  if (tag === 'h5') return HeadingLevel.HEADING_5
  if (tag === 'h6') return HeadingLevel.HEADING_6
  return HeadingLevel.HEADING_1
}

/**
 * 把 heading tag 映射到模板元素类型，并为 H4-H6 保留独立样式解析（不再把 H4 折叠为 H3）。
 */
function headingElementType(tag = 'h1'): ExportElementType {
  if (tag === 'h1') return 'h1'
  if (tag === 'h2') return 'h2'
  return 'h3'
}

function resolveHeadingStyle(tag = 'h1'): ExportElementStyle | undefined {
  const store = writeDocxRenderContext.getStore()
  if (!store) return undefined
  if (tag === 'h1') return store.template.styles.h1
  if (tag === 'h2') return store.template.styles.h2
  if (tag === 'h3') return store.template.styles.h3
  if (tag === 'h4') return resolveH4Style(store.template)
  const h4 = resolveH4Style(store.template)
  const decrement = tag === 'h5' ? 0.5 : 1
  return { ...h4, fontSize: Math.max(10, Number((h4.fontSize - decrement).toFixed(1))) }
}

function nextAutoHeadingPrefix(tag: string, rawText: string): string {
  const store = writeDocxRenderContext.getStore()
  if (!store?.template.autoNumberHeadings) return ''
  if (EXPLICIT_HEADING_NUMBER_RE.test(rawText.trim())) return ''
  const level = tag === 'h1' ? 1 : tag === 'h2' ? 2 : tag === 'h3' ? 3 : tag === 'h4' ? 4 : 0
  if (level === 0) return ''
  const counters = store.headingCounters
  if (level === 1) {
    counters[0] += 1
    counters[1] = 0
    counters[2] = 0
    counters[3] = 0
    return `${counters[0]} `
  }
  if (level === 2) {
    if (counters[0] === 0) counters[0] = 1
    counters[1] += 1
    counters[2] = 0
    counters[3] = 0
    return `${counters[0]}.${counters[1]} `
  }
  if (level === 3) {
    if (counters[0] === 0) counters[0] = 1
    if (counters[1] === 0) counters[1] = 1
    counters[2] += 1
    counters[3] = 0
    return `${counters[0]}.${counters[1]}.${counters[2]} `
  }
  if (counters[0] === 0) counters[0] = 1
  if (counters[1] === 0) counters[1] = 1
  if (counters[2] === 0) counters[2] = 1
  counters[3] += 1
  return `${counters[0]}.${counters[1]}.${counters[2]}.${counters[3]} `
}

function headingSize(tag = 'h1'): number {
  if (tag === 'h1') return 34
  if (tag === 'h2') return 29
  if (tag === 'h3') return 25
  return 22
}

function inlinePlainText(token: MarkdownToken | undefined): string {
  if (!token) return ''
  if (token.children?.length) {
    return token.children
      .map((child) => {
        if (child.type === 'image') return child.content || child.attrGet?.('alt') || ''
        if (child.children?.length) return child.children.map((nested) => nested.content).join('')
        return child.content
      })
      .join('')
  }
  return token.content
}

function preprocessMarkdown(content: string): string {
  const lines = content.replace(/\r\n?/g, '\n').split('\n')
  let inFence = false
  let fenceChar = ''
  const out: string[] = []
  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx]!
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/)
    if (fenceMatch) {
      if (!inFence) {
        inFence = true
        fenceChar = fenceMatch[1]![0]!
      } else if (fenceMatch[1]![0] === fenceChar) {
        inFence = false
      }
      out.push(line)
      continue
    }
    if (!inFence && /^\s*\|.*\|\s*$/.test(line) && !/^\s*\|[\s|:-]+\|\s*$/.test(line) && line.includes('||')) {
      // 将 Markdown 表格行内（非反引号内）的相邻双竖线 || 转为 colspan 标记，保留普通空格空单元格 |  |
      let transformed = ''
      let inCode = false
      for (let c = 0; c < line.length; c += 1) {
        const ch = line[c]!
        if (ch === '`') {
          inCode = !inCode
          transformed += ch
        } else if (!inCode && ch === '|' && line[c + 1] === '|') {
          transformed += `|${COLSPAN_SENTINEL}`
        } else {
          transformed += ch
        }
      }
      out.push(transformed)
      continue
    }
    out.push(line)
  }
  return out.join('\n')
}

async function buildMathRun(source: string, display: boolean): Promise<any> {
  const editable = buildWriteMathOmml(source, display)
  if (editable) return editable
  const image = await renderWriteMathImage(source, display)
  if (image) {
    const fontSizePt = templateStyle(display ? 'p' : currentInlineElementType())?.fontSize ?? 11
    return new ImageRun({ type: 'png', data: image.png, transformation: writeMathImageTransformation(image, fontSizePt, display), altText: { title: source, description: source, name: 'Mathematical formula' } })
  }
  return textRun(`[公式无法排版：${source}]`, { color: '9B1C1C' })
}

export async function buildDocxFromMarkdown(options: {
  sourcePath: string
  content: string
  title?: string
  workspaceRoot?: string
  strictImages?: boolean
  plainText?: boolean
  /**
   * 导出模板。若提供，标题/正文/表格/代码块的字体、字号、颜色、行距、缩进、
   * 对齐和页边距均由模板驱动；缺省时回退到 0.3.0 硬编码默认值（向后兼容）。
   */
  template?: ExportStyleTemplate
}): Promise<Buffer> {
  return writeDocxRenderContext.run(
    {
      template: options.template ?? resolveExportTemplate(undefined),
      inlineElementType: 'p',
      orientation: 'portrait',
      workspaceRoot: options.workspaceRoot,
      strictImages: options.strictImages,
      diagrams: new Map(),
      footnoteReferences: new Set(),
      headingBookmarks: new Map(),
      nextBookmarkId: bookmarkUniqueNumericIdGen(),
      orderedListCounter: 0,
      orderedListReferences: [],
      headingCounters: [0, 0, 0, 0],
      figureCounter: 0,
      tableCounter: 0
    },
    () => buildDocxFromMarkdownInner(options)
  )
}

type DocxBlock = Paragraph | Table | TableOfContents
type RenderedDocxSection = {
  orientation: 'portrait' | 'landscape'
  children: DocxBlock[]
}

function buildCaptionParagraph(kind: 'Figure' | 'Table', number: number, captionText: string): Paragraph {
  const label = kind === 'Figure' ? '图 ' : '表 '
  const seqField = new SimpleField(`SEQ ${kind} \\* ARABIC`, String(number))
  return paragraph(
    [
      textRun(label, { bold: true }, 'table'),
      seqField,
      textRun(captionText ? `  ${captionText}` : '', {}, 'table')
    ],
    {
      alignment: AlignmentType.CENTER,
      spacing: { before: 100, after: 140, line: 280, lineRule: 'auto' },
      indent: {}
    },
    'table'
  )
}

function isStandaloneImageInline(inlineToken: MarkdownToken | undefined): { alt: string } | null {
  const meaningful = (inlineToken?.children ?? []).filter(
    (child) => child.type !== 'softbreak' && !(child.type === 'text' && !child.content.trim())
  )
  if (meaningful.length !== 1 || meaningful[0]?.type !== 'image') return null
  const img = meaningful[0]
  const src = img.attrGet?.('src') ?? ''
  const alt = (img.content || basename(src) || '').trim()
  return alt ? { alt } : null
}

function nextNonEmptyTokenIsTable(tokens: MarkdownToken[], index: number): boolean {
  const next = tokens[index + 3]
  if (!next) return false
  if (next.type === 'table_open') return true
  if (next.type === 'html_block' && /^<table\b/i.test(next.content.trim())) return true
  return false
}

async function renderDocxSections(
  tokens: MarkdownToken[],
  sourcePath: string,
  allowLandscapeSections = true
): Promise<RenderedDocxSection[]> {
  const sections: RenderedDocxSection[] = []
  let currentOrientation: 'portrait' | 'landscape' = 'portrait'
  let children: DocxBlock[] = []
  const listStack: ListState[] = []
  let blockquoteDepth = 0

  const flushSection = (): void => {
    if (children.length > 0) {
      sections.push({ orientation: currentOrientation, children })
      children = []
    }
  }

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]
    if (token.type === 'html_block') {
      const trimmed = token.content.trim()
      if (allowLandscapeSections && LANDSCAPE_START_RE.test(trimmed)) {
        flushSection()
        currentOrientation = 'landscape'
        const store = writeDocxRenderContext.getStore()
        if (store) store.orientation = 'landscape'
        continue
      }
      if (allowLandscapeSections && LANDSCAPE_END_RE.test(trimmed)) {
        flushSection()
        currentOrientation = 'portrait'
        const store = writeDocxRenderContext.getStore()
        if (store) store.orientation = 'portrait'
        continue
      }
      const htmlTable = tryParseSafeHtmlTable(trimmed)
      if (htmlTable) {
        children.push(htmlTable)
        continue
      }
      // Unsupported HTML remains visible source, just as in the safe preview.
      // Highlighting creates text runs only; tags, links and resources stay inert.
      children.push(paragraph(highlightedCodeRuns(token.content.replace(/\n$/, ''), 'html'), {}, 'code'))
      continue
    }
    if (token.type === 'heading_open') {
      const inlineToken = tokens[i + 1]
      const headingType = headingElementType(token.tag)
      const headingStyle = resolveHeadingStyle(token.tag)
      const headingRunOpts = headingStyle ? elementStyleToRunOptions(headingStyle) : undefined
      const headingParaOpts = headingStyle ? elementStyleToParagraphOptions(headingStyle) : undefined
      const rawHeadingText = inlinePlainText(inlineToken)
      const numberPrefix = nextAutoHeadingPrefix(token.tag ?? 'h1', rawHeadingText)
      const hasAdvancedInline = inlineToken.children?.some((child) => ['math_inline', 'footnote_ref', 'link_open'].includes(child.type))
      const context = writeDocxRenderContext.getStore()
      const headingChildren = hasAdvancedInline && context
        ? [
            ...(numberPrefix
              ? [textRun(numberPrefix, {
                  size: headingRunOpts?.size ?? headingSize(token.tag),
                  bold: headingRunOpts?.bold ?? true,
                  color: headingRunOpts?.color ?? '0F172A',
                  font: headingRunOpts?.font
                }, headingType)]
              : []),
            ...(await writeDocxRenderContext.run(
              { ...context, inlineElementType: headingType, inlineStyleOverride: headingStyle },
              () => parseInlineTokens(inlineToken.children!, sourcePath)
            ))
          ]
        : [textRun(`${numberPrefix}${rawHeadingText}`, {
          size: headingRunOpts?.size ?? headingSize(token.tag),
          bold: headingRunOpts?.bold ?? true,
          color: headingRunOpts?.color ?? '0F172A',
          font: headingRunOpts?.font
        }, headingType)]
      const bookmarkName = context?.headingBookmarks.get(token.attrGet?.('id') ?? '')
      const bookmarkId = bookmarkName ? context!.nextBookmarkId() : undefined
      const bookmarkedChildren = bookmarkName && bookmarkId !== undefined
        ? [new BookmarkStart(bookmarkName, bookmarkId), ...headingChildren, new BookmarkEnd(bookmarkId)]
        : headingChildren
      children.push(
        paragraph(bookmarkedChildren, {
          heading: headingLevel(token.tag),
          spacing: headingParaOpts?.spacing ?? { before: token.tag === 'h1' ? 200 : 160, after: 120, line: 300, lineRule: 'auto' },
          alignment: headingParaOpts?.alignment,
          indent: headingParaOpts?.indent
        }, headingType, headingStyle)
      )
      i += 2
      continue
    }

    if (token.type === 'bullet_list_open' || token.type === 'ordered_list_open') {
      const isOrdered = token.type === 'ordered_list_open'
      let reference = 'workwise-bullet'
      if (isOrdered) {
        const parentOrdered = [...listStack].reverse().find((item) => item.type === 'ordered')
        if (parentOrdered) {
          reference = parentOrdered.reference
        } else {
          const store = writeDocxRenderContext.getStore()
          if (store) {
            store.orderedListCounter += 1
            reference = `workwise-ordered-${store.orderedListCounter}`
            store.orderedListReferences.push(reference)
          } else {
            reference = 'workwise-ordered'
          }
        }
      }
      listStack.push({
        type: isOrdered ? 'ordered' : 'bullet',
        level: Math.min(listStack.length, 8),
        reference
      })
      continue
    }
    if (token.type === 'bullet_list_close' || token.type === 'ordered_list_close') {
      listStack.pop()
      continue
    }
    if (token.type === 'blockquote_open') {
      blockquoteDepth += 1
      continue
    }
    if (token.type === 'blockquote_close') {
      blockquoteDepth = Math.max(0, blockquoteDepth - 1)
      continue
    }

    if (token.type === 'paragraph_open') {
      const inlineToken = tokens[i + 1]
      const store = writeDocxRenderContext.getStore()
      const currentList = listStack[listStack.length - 1]
      const inListOrQuote = Boolean(currentList) || blockquoteDepth > 0

      // 启用图表自动编号时，将紧邻表格上方的“表 X-Y ... / Table ...”题注段落转为原生 SEQ Table 域
      if (store?.template.autoNumberCaptions && !inListOrQuote && nextNonEmptyTokenIsTable(tokens, i)) {
        const plain = inlinePlainText(inlineToken).trim()
        const tableCaptionMatch = plain.match(/^(?:表|Table)\s*(?:[\d.\-—]+)?\s*(.*)$/i)
        if (tableCaptionMatch) {
          store.tableCounter += 1
          children.push(buildCaptionParagraph('Table', store.tableCounter, (tableCaptionMatch[1] ?? '').trim()))
          i += 2
          continue
        }
      }

      const standaloneImg = !inListOrQuote ? isStandaloneImageInline(inlineToken) : null
      const runs = inlineToken?.children
        ? await parseInlineTokens(inlineToken.children, sourcePath)
        : [textRun(inlineToken?.content ?? '', {}, 'p')]
      // 正文段落：字体/字号/颜色由模板 p 元素驱动（通过 paragraph 工厂的 elementType 参数）。
      // 列表项和引用块保留各自的紧凑 spacing / 缩进 / 边框，覆盖模板的段落属性。
      const paraStyle = templateStyle('p')
      const paraOpts = paraStyle ? elementStyleToParagraphOptions(paraStyle) : undefined
      children.push(
        paragraph(runs, {
          numbering: currentList
            ? {
                reference: currentList.reference,
                level: currentList.level
              }
            : undefined,
          indent: blockquoteDepth > 0
            ? { left: 360 * blockquoteDepth }
            : (inListOrQuote || standaloneImg ? undefined : paraOpts?.indent),
          border:
            blockquoteDepth > 0
              ? { left: { style: BorderStyle.SINGLE, size: 8, color: 'C7D2FE', space: 8 } }
              : undefined,
          shading:
            blockquoteDepth > 0
              ? { type: ShadingType.CLEAR, fill: 'F8FAFC', color: 'auto' }
              : undefined,
          alignment: standaloneImg
            ? AlignmentType.CENTER
            : (inListOrQuote ? undefined : paraOpts?.alignment),
          spacing: currentList
            ? { before: 0, after: 80, line: 330, lineRule: 'auto' }
            : (blockquoteDepth > 0
                ? { before: 60, after: 140, line: 360, lineRule: 'auto' }
                : (paraOpts?.spacing ?? { before: 60, after: 140, line: 360, lineRule: 'auto' }))
        }, 'p')
      )
      if (store?.template.autoNumberCaptions && standaloneImg) {
        store.figureCounter += 1
        children.push(buildCaptionParagraph('Figure', store.figureCounter, standaloneImg.alt))
      }
      i += 2
      continue
    }

    if (token.type === 'fence' || token.type === 'code_block') {
      const language = ((token.info ?? '').trim().split(/\s+/)[0] ?? '').toLowerCase()
      if (language === 'math' || language === 'latex') {
        children.push(paragraph([await buildMathRun(token.content, true)], { alignment: AlignmentType.CENTER }, 'p'))
        continue
      }
      if (language === 'mermaid') {
        const store = writeDocxRenderContext.getStore()
        const diagram = store?.diagrams.get(token.content)
        if (diagram) {
          const maxDiagramWidth = Math.max(420, Math.round(currentContentWidthDxa() / 16))
          const scale = Math.min(1, maxDiagramWidth / diagram.width, 760 / diagram.height)
          children.push(paragraph([new ImageRun({ type: 'png', data: diagram.png, transformation: { width: Math.max(1, Math.round(diagram.width * scale)), height: Math.max(1, Math.round(diagram.height * scale)) }, altText: { title: 'Mermaid diagram', description: token.content, name: 'Mermaid diagram' } })], { alignment: AlignmentType.CENTER }, 'p'))
          if (store?.template.autoNumberCaptions) {
            store.figureCounter += 1
            children.push(buildCaptionParagraph('Figure', store.figureCounter, '作业与质量控制流程图'))
          }
        } else {
          children.push(paragraph([textRun('Mermaid 图表未能绘制，保留原始代码。', { color: '9B1C1C' })], {}, 'p'))
          children.push(paragraph(highlightedCodeRuns(token.content.replace(/\n$/, ''), ''), {}, 'code'))
        }
        continue
      }
      // 代码块：字体由模板 code 元素驱动（在 highlightedCodeRuns 内部已处理），
      // 段落 spacing/indent 也从 code 元素读取，保留灰底和边框装饰。
      const codeParaStyle = templateStyle('code')
      const codeParaOpts = codeParaStyle ? elementStyleToParagraphOptions(codeParaStyle) : undefined
      children.push(
        paragraph(highlightedCodeRuns(token.content.replace(/\n$/, ''), language), {
          border: {
            top: { style: BorderStyle.SINGLE, size: 2, color: 'E5E7EB' },
            bottom: { style: BorderStyle.SINGLE, size: 2, color: 'E5E7EB' },
            left: { style: BorderStyle.SINGLE, size: 2, color: 'E5E7EB' },
            right: { style: BorderStyle.SINGLE, size: 2, color: 'E5E7EB' }
          },
          shading: { type: ShadingType.CLEAR, fill: 'F3F4F6', color: 'auto' },
          spacing: codeParaOpts?.spacing ?? { before: 140, after: 180, line: 280, lineRule: 'auto' },
          indent: codeParaOpts?.indent,
          alignment: codeParaOpts?.alignment
        }, 'code')
      )
      continue
    }

    if (token.type === 'table_open') {
      const result = await parseTable(tokens, i, sourcePath)
      children.push(result.table)
      i = result.nextIndex - 1
      continue
    }

    if (token.type === 'hr') {
      children.push(
        new Paragraph({
          border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' } },
          spacing: { before: 180, after: 180 }
        })
      )
    }
    if (token.type === 'math_block') children.push(paragraph([await buildMathRun(token.content, true)], { alignment: AlignmentType.CENTER }, 'p'))
  }

  flushSection()
  if (sections.length === 0) {
    sections.push({ orientation: 'portrait', children: [paragraph([textRun('', {}, 'p')], {}, 'p')] })
  }
  return sections
}

async function renderDocxBlocks(tokens: MarkdownToken[], sourcePath: string): Promise<Array<Paragraph | Table>> {
  const sections = await renderDocxSections(tokens, sourcePath, false)
  return sections.flatMap((section) => section.children).filter(
    (block): block is Paragraph | Table => block instanceof Paragraph || block instanceof Table
  )
}

function stringMeta(data: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const val = data[key]
    if (typeof val === 'string' && val.trim()) return val.trim()
    if (Array.isArray(val) && typeof val[0] === 'string' && val[0].trim()) return val[0].trim()
  }
  return ''
}

function buildEngineeringCoverPageBlocks(
  frontmatterData: Record<string, unknown>,
  fallbackTitle: string
): Array<Paragraph | Table> {
  const title = stringMeta(frontmatterData, 'title', 'projectName') || fallbackTitle
  const projectCode = stringMeta(frontmatterData, 'projectCode')
  const standard = stringMeta(frontmatterData, 'standard', 'standards')
  const grade = stringMeta(frontmatterData, 'grade', 'protectionGrade')
  const organization = stringMeta(frontmatterData, 'organization')
  const date = stringMeta(frontmatterData, 'date') || new Date().toISOString().slice(0, 10)
  const version = stringMeta(frontmatterData, 'version') || 'V1.0（待审稿）'

  const metaRows: TableCellSpec[][] = [
    [
      { header: true, children: [textRun('项目编号', { bold: true }, 'table')] },
      { header: false, children: [textRun(projectCode || '—', {}, 'table')] },
      { header: true, children: [textRun('文件版本', { bold: true }, 'table')] },
      { header: false, children: [textRun(version, {}, 'table')] }
    ],
    [
      { header: true, children: [textRun('执行标准', { bold: true }, 'table')] },
      { header: false, children: [textRun(standard || '—', {}, 'table')] },
      { header: true, children: [textRun('安全保护等级', { bold: true }, 'table')] },
      { header: false, children: [textRun(grade || '—', {}, 'table')] }
    ],
    [
      { header: true, children: [textRun('编制单位', { bold: true }, 'table')] },
      { header: false, children: [textRun(organization || '（待填写）', {}, 'table')] },
      { header: true, children: [textRun('编制日期', { bold: true }, 'table')] },
      { header: false, children: [textRun(date, {}, 'table')] }
    ]
  ]

  // 签署栏严格留空，绝不由 AI 自动签署
  const signoffRows: TableCellSpec[][] = [
    [
      { header: true, children: [textRun('签署角色', { bold: true }, 'table')] },
      { header: true, children: [textRun('姓名', { bold: true }, 'table')] },
      { header: true, children: [textRun('执业资格 / 职称', { bold: true }, 'table')] },
      { header: true, children: [textRun('日期', { bold: true }, 'table')] },
      { header: true, children: [textRun('签字', { bold: true }, 'table')] }
    ],
    ...['编制', '校核', '审核', '批准'].map((role) => [
      { header: false, children: [textRun(role, { bold: true }, 'table')] },
      { header: false, children: [textRun('', {}, 'table')] },
      { header: false, children: [textRun('', {}, 'table')] },
      { header: false, children: [textRun('', {}, 'table')] },
      { header: false, children: [textRun('', {}, 'table')] }
    ])
  ]

  const revisionRows: TableCellSpec[][] = [
    [
      { header: true, children: [textRun('版本号', { bold: true }, 'table')] },
      { header: true, children: [textRun('修订日期', { bold: true }, 'table')] },
      { header: true, children: [textRun('修订说明', { bold: true }, 'table')] },
      { header: true, children: [textRun('修订人', { bold: true }, 'table')] }
    ],
    [
      { header: false, children: [textRun(version, {}, 'table')] },
      { header: false, children: [textRun(date, {}, 'table')] },
      { header: false, children: [textRun('初始编制稿（待专业校审）', {}, 'table')] },
      { header: false, children: [textRun('', {}, 'table')] }
    ]
  ]

  return [
    paragraph(
      [textRun(projectCode ? `文件编号：${projectCode}` : '工程技术文件', { size: 21, color: '475569' }, 'table')],
      { alignment: AlignmentType.RIGHT, spacing: { before: 120, after: 480 }, indent: {} }
    ),
    paragraph(
      [textRun(title, { size: 44, bold: true, color: '0F172A' }, 'h1')],
      { alignment: AlignmentType.CENTER, spacing: { before: 720, after: 280 }, indent: {} }
    ),
    paragraph(
      [textRun(organization || '工程监测与测绘技术文件', { size: 26, color: '334155' }, 'h2')],
      { alignment: AlignmentType.CENTER, spacing: { before: 120, after: 480 }, indent: {} }
    ),
    buildTableFromRows(metaRows),
    paragraph(
      [textRun('签署栏（须由具备相应执业资格的工程师人工核验并签字确认）', { size: 21, bold: true, color: '1E293B' }, 'table')],
      { alignment: AlignmentType.LEFT, spacing: { before: 360, after: 120 }, indent: {} }
    ),
    buildTableFromRows(signoffRows),
    paragraph(
      [textRun('文档修订记录', { size: 21, bold: true, color: '1E293B' }, 'table')],
      { alignment: AlignmentType.LEFT, spacing: { before: 320, after: 120 }, indent: {} }
    ),
    buildTableFromRows(revisionRows),
    new Paragraph({ children: [new PageBreak()] })
  ]
}

function buildTocBlocks(): DocxBlock[] {
  return [
    paragraph(
      [textRun('目  录', { size: 32, bold: true, color: '0F172A' }, 'h1')],
      { alignment: AlignmentType.CENTER, spacing: { before: 120, after: 240 }, indent: {} }
    ),
    new TableOfContents('目录', {
      hyperlink: true,
      headingStyleRange: '1-3',
      useAppliedParagraphOutlineLevel: true,
      hideTabAndPageNumbersInWebView: true
    }),
    new Paragraph({ children: [new PageBreak()] })
  ]
}

function buildRunningHeader(title: string, projectCode: string): Header {
  const label = projectCode ? `${projectCode}  |  ${title}` : title
  return new Header({
    children: [
      new Paragraph({
        alignment: AlignmentType.RIGHT,
        border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1', space: 4 } },
        spacing: { before: 0, after: 80 },
        children: [textRun(label, { size: 18, color: '64748B' }, 'table')]
      })
    ]
  })
}

function buildRunningFooter(): Footer {
  return new Footer({
    children: [
      new Paragraph({
        alignment: AlignmentType.CENTER,
        border: { top: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1', space: 4 } },
        spacing: { before: 80, after: 0 },
        children: [
          textRun('第 ', { size: 18, color: '64748B' }, 'table'),
          new TextRun({ children: [PageNumber.CURRENT], size: 18, color: '64748B' }),
          textRun(' 页 共 ', { size: 18, color: '64748B' }, 'table'),
          new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 18, color: '64748B' }),
          textRun(' 页', { size: 18, color: '64748B' }, 'table')
        ]
      })
    ]
  })
}

type NativeFootnoteBlocks = [Paragraph, ...Array<Paragraph | Table>]

function normalizeNativeFootnoteBlocks(blocks: Array<Paragraph | Table>): NativeFootnoteBlocks {
  const [first, ...rest] = blocks
  // docx prepends its native note mark to the first Paragraph. Tables are valid
  // subsequent footnote blocks, and even an empty note needs that mark carrier.
  return first instanceof Paragraph ? [first, ...rest] : [paragraph([], {}, 'p'), ...blocks]
}

function buildBulletLevels(): Array<{
  level: number
  format: (typeof LevelFormat)[keyof typeof LevelFormat]
  text: string
  alignment: (typeof AlignmentType)[keyof typeof AlignmentType]
  style?: { paragraph: { indent: { left: number; hanging: number } } }
}> {
  const glyphs = ['\u2022', '\u25E6', '\u25AA']
  return Array.from({ length: 9 }, (_, level) => ({
    level,
    format: LevelFormat.BULLET,
    text: glyphs[level % glyphs.length],
    alignment: AlignmentType.LEFT,
    style: { paragraph: { indent: { left: 360 * (level + 1), hanging: 240 } } }
  }))
}

function buildOrderedLevels(): Array<{
  level: number
  format: (typeof LevelFormat)[keyof typeof LevelFormat]
  text: string
  alignment: (typeof AlignmentType)[keyof typeof AlignmentType]
  style?: { paragraph: { indent: { left: number; hanging: number } } }
}> {
  const formats = [LevelFormat.DECIMAL, LevelFormat.LOWER_LETTER, LevelFormat.LOWER_ROMAN]
  return Array.from({ length: 9 }, (_, level) => ({
    level,
    format: formats[level % formats.length],
    text: `%${level + 1}.`,
    alignment: AlignmentType.LEFT,
    style: { paragraph: { indent: { left: 360 * (level + 1), hanging: 240 } } }
  }))
}

async function buildDocxFromMarkdownInner(options: {
  sourcePath: string
  content: string
  title?: string
  plainText?: boolean
}): Promise<Buffer> {
  const context = writeDocxRenderContext.getStore()!
  const template = context.template
  let renderedSections: RenderedDocxSection[]
  let frontmatterData: Record<string, unknown> = {}
  const footnotes: Record<string, { children: NativeFootnoteBlocks }> = {}

  if (template.referenceDocxPath) {
    const refMeta = await extractReferenceDocxMetadata(template.referenceDocxPath)
    if (refMeta?.margins) {
      template.pageLayout = { ...template.pageLayout, ...refMeta.margins }
    }
    if (refMeta?.headerText && !frontmatterData.headerText) {
      frontmatterData = { ...frontmatterData, headerText: refMeta.headerText }
    }
    if (refMeta?.asciiFont || refMeta?.eastAsiaFont) {
      for (const elementKey of ['h1', 'h2', 'h3', 'p', 'table'] as const) {
        const currentStyle = template.styles[elementKey]
        if (!currentStyle) continue
        if (refMeta.asciiFont) currentStyle.fontFamilyAscii = refMeta.asciiFont
        if (refMeta.eastAsiaFont) currentStyle.fontFamilyEastAsia = refMeta.eastAsiaFont
      }
      if (template.h4Style) {
        if (refMeta.asciiFont) template.h4Style.fontFamilyAscii = refMeta.asciiFont
        if (refMeta.eastAsiaFont) template.h4Style.fontFamilyEastAsia = refMeta.eastAsiaFont
      }
    }
  }

  if (options.plainText) {
    const lines = options.content.replace(/\r\n?/g, '\n').split('\n')
    renderedSections = [{
      orientation: 'portrait',
      children: lines.map((line) => paragraph([textRun(line, {}, 'p')], {}, 'p'))
    }]
  } else {
    const parsed = parseMarkdownFrontmatter(options.content)
    frontmatterData = { ...frontmatterData, ...parsed.data }
    const tokens = md.parse(preprocessMarkdown(DOCUMENT_EXTENSIONS.has(extname(options.sourcePath).toLowerCase()) && parsed.endOffset ? parsed.body : options.content), {}) as MarkdownToken[]
    const diagramSources = tokens.filter((token) => token.type === 'fence' && (token.info ?? '').trim().split(/\s+/)[0].toLowerCase() === 'mermaid').map((token) => token.content)
    context.headingBookmarks = new Map([...assignWriteExportHeadings(tokens)].map(([slug, heading]) => [slug, heading.bookmark]))
    context.diagrams = await renderWriteMermaidDiagrams(diagramSources)
    const footnoteStart = tokens.findIndex((token) => token.type === 'footnote_block_open')
    renderedSections = await renderDocxSections(footnoteStart === -1 ? tokens : tokens.slice(0, footnoteStart), options.sourcePath, true)
    if (footnoteStart !== -1) {
      for (let index = footnoteStart + 1; index < tokens.length; index += 1) {
        const token = tokens[index]
        if (token.type !== 'footnote_open' || !Number.isInteger(token.meta?.id)) continue
        const end = tokens.findIndex((candidate, cursor) => cursor > index && candidate.type === 'footnote_close')
        if (end === -1) break
        const body = tokens.slice(index + 1, end).filter((candidate) => candidate.type !== 'footnote_anchor')
        footnotes[String(token.meta!.id! + 1)] = { children: normalizeNativeFootnoteBlocks(await renderDocxBlocks(body, options.sourcePath)) }
        index = end
      }
    }
  }

  const orderedRefs = context.orderedListReferences.length > 0
    ? context.orderedListReferences
    : ['workwise-ordered']

  const docTitle = stringMeta(frontmatterData, 'title', 'projectName') || options.title || basename(options.sourcePath)
  const projectCode = stringMeta(frontmatterData, 'projectCode')
  const headerTitle = stringMeta(frontmatterData, 'headerText') || docTitle
  const pageWidth = template.pageLayout.pageWidthTwips ?? A4_PAGE_WIDTH_DXA
  const pageHeight = template.pageLayout.pageHeightTwips ?? A4_PAGE_HEIGHT_DXA
  const sectionMargin = pageLayoutToSectionMargin(template.pageLayout)

  const leadingBlocks: DocxBlock[] = []
  if (template.includeCoverPage && !options.plainText) {
    leadingBlocks.push(...buildEngineeringCoverPageBlocks(frontmatterData, docTitle))
  }
  if (template.includeToc && !options.plainText) {
    leadingBlocks.push(...buildTocBlocks())
  }
  if (leadingBlocks.length > 0) {
    if (renderedSections[0]?.orientation === 'portrait') {
      renderedSections[0] = {
        orientation: 'portrait',
        children: [...leadingBlocks, ...renderedSections[0].children]
      }
    } else {
      renderedSections = [{ orientation: 'portrait', children: leadingBlocks }, ...renderedSections]
    }
  }

  const docxSections: ISectionOptions[] = renderedSections.map((section) => ({
    properties: {
      page: {
        size: {
          width: pageWidth,
          height: pageHeight,
          orientation: section.orientation === 'landscape'
            ? PageOrientation.LANDSCAPE
            : PageOrientation.PORTRAIT
        },
        margin: sectionMargin
      }
    },
    ...(template.includeHeaderFooter
      ? {
          headers: { default: buildRunningHeader(headerTitle, projectCode) },
          footers: { default: buildRunningFooter() }
        }
      : {}),
    children: section.children.length > 0
      ? section.children
      : [paragraph([textRun('', {}, 'p')], {}, 'p')]
  }))

  const doc = new Document({
    creator: 'RailWise AI',
    title: docTitle,
    // 仅在启用目录域时写入 updateFields，保证无 TOC 文档不触发 Word 启动全量刷新
    ...(template.includeToc ? { features: { updateFields: true } } : {}),
    // docx 9.x types restrict all blocks to Paragraph, although its serializer
    // supports tables after the first Paragraph. Normalize that runtime contract
    // above and keep this library type adaptation at the constructor boundary.
    footnotes: footnotes as unknown as IPropertiesOptions['footnotes'],
    numbering: {
      config: [
        {
          reference: 'workwise-bullet',
          levels: buildBulletLevels()
        },
        ...orderedRefs.map((reference) => ({
          reference,
          levels: buildOrderedLevels()
        }))
      ]
    },
    sections: docxSections
  })

  const archive = await JSZip.loadAsync(await Packer.toBuffer(doc))
  if (template.includeToc) {
    const docPart = archive.file('word/document.xml')
    if (docPart) {
      const xml = await docPart.async('string')
      const canonical = xml.replace(
        'TOC \\h \\o &quot;1-3&quot; \\u \\z',
        'TOC \\o &quot;1-3&quot; \\h \\z \\u'
      )
      if (canonical !== xml) archive.file('word/document.xml', canonical)
    }
  }
  const notesPart = archive.file('word/footnotes.xml')
  if (notesPart) {
    const xml = new DOMParser().parseFromString(await notesPart.async('string'), 'application/xml')
    // docx 9.x prepends an automatic note mark to every footnote, including
    // its separator entries. Those special entries contain only separators,
    // not numbered content; remove the spurious marks without changing notes.
    for (const note of Array.from(xml.getElementsByTagName('w:footnote'))) {
      if (!['separator', 'continuationSeparator'].includes(note.getAttribute('w:type') ?? '')) continue
      for (const mark of Array.from(note.getElementsByTagName('w:footnoteRef'))) {
        const run = mark.parentNode
        if (run?.nodeName === 'w:r') run.parentNode?.removeChild(run)
      }
    }
    archive.file('word/footnotes.xml', new XMLSerializer().serializeToString(xml))
  }
  return archive.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}
