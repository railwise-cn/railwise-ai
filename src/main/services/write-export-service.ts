import { BrowserWindow, clipboard, dialog } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createWriteMarkdownIt } from '../../shared/write-advanced-markdown'
import type {
  WriteExportFormat,
  WriteExportPayload,
  WriteExportResult,
  WriteRichClipboardPayload,
  WriteRichClipboardResult
} from '../../shared/write-export'
import { resolveWriteMarkdownResource } from '../../shared/write-markdown-resource'
import type { ExportElementStyle, ExportStyleTemplate } from '../../shared/write-export-templates'
import { resolveWorkspaceFile } from './workspace-service'
import { buildDocxFromMarkdown } from './write-docx-service'
import { parseMarkdownFrontmatter } from './write-document-service'
import { readWriteImageResource } from './write-image-resource'
import { resolveExportTemplate, resolveH4Style } from './write-docx-styles'
import { loadWriteMathExportCss, renderWriteMermaidDiagrams } from './write-advanced-renderer'
import { assignWriteExportHeadings, resolveWriteExportLink } from './write-export-link'
import { atomicWriteFile as durableWriteFile } from './durable-file'

const EXPORT_CSS = `
  :root {
    color-scheme: light;
  }

  * {
    box-sizing: border-box;
  }

  html {
    background: #ffffff;
  }

  body {
    margin: 0;
    background: #ffffff;
    color: #111827;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC",
      "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
    font-size: 15px;
    line-height: 1.72;
  }

  a {
    color: #0f62fe;
    text-decoration: none;
  }

  a:hover {
    text-decoration: underline;
  }

  .document-shell {
    padding: 22mm 18mm;
  }

  .markdown-body {
    max-width: 100%;
  }

  .markdown-body > :first-child {
    margin-top: 0;
  }

  .markdown-body > :last-child {
    margin-bottom: 0;
  }

  .markdown-body p,
  .markdown-body ul,
  .markdown-body ol,
  .markdown-body blockquote,
  .markdown-body pre,
  .markdown-body table {
    margin: 0 0 1em;
  }

  .markdown-body h1,
  .markdown-body h2,
  .markdown-body h3,
  .markdown-body h4,
  .markdown-body h5,
  .markdown-body h6 {
    margin: 1.45em 0 0.65em;
    line-height: 1.24;
    color: #0f172a;
    font-weight: 700;
  }

  .markdown-body h1 {
    font-size: 2em;
    border-bottom: 1px solid #e5e7eb;
    padding-bottom: 0.3em;
  }

  .markdown-body h2 {
    font-size: 1.55em;
    border-bottom: 1px solid #edf2f7;
    padding-bottom: 0.24em;
  }

  .markdown-body h3 {
    font-size: 1.25em;
  }

  .markdown-body ul,
  .markdown-body ol {
    padding-left: 1.5em;
  }

  .markdown-body li + li {
    margin-top: 0.3em;
  }

  .markdown-body .contains-task-list {
    list-style: none;
    padding-left: 0;
  }

  .markdown-body .task-list-item {
    list-style: none;
  }

  .markdown-body input[type="checkbox"] {
    margin: 0 0.45em 0 0;
    transform: translateY(0.1em);
  }

  .markdown-body blockquote {
    padding: 0.3em 0 0.3em 1em;
    border-left: 4px solid #dbe4ff;
    color: #475569;
    background: #f8fbff;
  }

  .markdown-body code {
    font-family: "SFMono-Regular", "Menlo", "Consolas", "Liberation Mono", monospace;
    font-size: 0.92em;
  }

  .markdown-body p code,
  .markdown-body li code,
  .markdown-body td code {
    padding: 0.12em 0.38em;
    border-radius: 0.42em;
    background: #f1f5f9;
    color: #0f172a;
  }

  .markdown-body pre {
    overflow-x: auto;
    padding: 0.95em 1.05em;
    border-radius: 0.9em;
    background: #0f172a;
    color: #e2e8f0;
    white-space: pre-wrap;
    word-break: break-word;
  }

  .markdown-body pre code {
    background: transparent;
    color: inherit;
    padding: 0;
  }

  .markdown-body hr {
    height: 1px;
    border: 0;
    background: #e5e7eb;
    margin: 1.6em 0;
  }

  .markdown-body table {
    width: 100%;
    border-collapse: collapse;
    font-size: 0.95em;
  }

  .markdown-body th,
  .markdown-body td {
    border: 1px solid #dbe3ee;
    padding: 0.5em 0.7em;
    vertical-align: top;
    text-align: left;
  }

  .markdown-body th {
    background: #f8fafc;
    font-weight: 700;
  }

  .markdown-body img {
    display: block;
    max-width: 100%;
    height: auto;
    margin: 1rem auto;
  }

  .write-math-block { overflow-x: auto; margin: 1em 0; }
  .write-math-error, .katex-error { color: #9b1c1c; white-space: pre-wrap; }
  .write-mermaid { margin: 1em 0; break-inside: avoid; }
  .write-mermaid svg { display: block; max-width: 100%; height: auto; margin: auto; }
  .write-mermaid-error { color: #9b1c1c; font-size: .9em; }
  .footnotes { margin-top: 2em; font-size: .9em; }
  .footnote-ref { font-size: .8em; }

  .markdown-body h1,
  .markdown-body h2,
  .markdown-body h3,
  .markdown-body h4,
  .markdown-body h5,
  .markdown-body h6 {
    break-after: avoid-page;
    page-break-after: avoid;
  }

  .markdown-body h1,
  .markdown-body h2,
  .markdown-body h3,
  .markdown-body h4,
  .markdown-body h5,
  .markdown-body h6,
  .markdown-body img,
  .markdown-body table,
  .markdown-body pre {
    break-inside: avoid;
  }

  .plain-text {
    margin: 0;
    white-space: pre-wrap;
    word-break: break-word;
    font-family: "SFMono-Regular", "Menlo", "Consolas", "Liberation Mono", monospace;
  }

  @page {
    size: A4;
    margin: 22mm 18mm;
  }

  @media print {
    .document-shell {
      padding: 0;
    }
    body {
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
  }
`

const LOCAL_IMAGE_PATTERN = /(<img\b[^>]*?\bsrc=")([^"]*)(")/gi

function isMarkdownFile(filePath: string): boolean {
  return /\.(md|markdown|mdx)$/i.test(filePath)
}

function basenameWithoutExtension(filePath: string): string {
  const name = basename(filePath)
  const extension = extname(name)
  return extension ? name.slice(0, -extension.length) : name
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function exportExtension(format: WriteExportFormat): string {
  if (format === 'html') return '.html'
  if (format === 'pdf') return '.pdf'
  if (format === 'doc') return '.doc'
  return '.docx'
}

function exportDialogFilter(format: WriteExportFormat): Electron.FileFilter {
  if (format === 'html') return { name: 'HTML', extensions: ['html'] }
  if (format === 'pdf') return { name: 'PDF', extensions: ['pdf'] }
  if (format === 'doc') return { name: 'DOC', extensions: ['doc'] }
  return { name: 'DOCX', extensions: ['docx'] }
}

function ensureExportExtension(targetPath: string, format: WriteExportFormat): string {
  const extension = exportExtension(format)
  return extname(targetPath).trim() ? targetPath : `${targetPath}${extension}`
}

function defaultExportPath(sourcePath: string, format: WriteExportFormat): string {
  return join(dirname(sourcePath), `${basenameWithoutExtension(sourcePath)}${exportExtension(format)}`)
}

export async function inlineLocalImagesInHtml(html: string, sourcePath?: string, workspaceRoot?: string, strictImages = false): Promise<string> {
  // React 19 emits eager image preload links during static rendering. The image src is
  // validated below; generated preload URLs must not bypass that same resource policy.
  html = html.replace(/<link\b[^>]*\brel="preload"[^>]*\bas="image"[^>]*\/?\s*>/gi, '')
  const SAFE_RASTER_DATA_IMAGE_URL = /^data:image\/(?:png|jpeg|jpg|gif|webp|bmp);base64,[A-Za-z0-9+/=\s]+$/i
  const matches = [...html.matchAll(LOCAL_IMAGE_PATTERN)]
  if (matches.length === 0) return html

  const replacements = new Map<string, string>()
  await Promise.all(
    matches.map(async (match) => {
      const rawSrc = match[2]
      if (replacements.has(rawSrc)) return
      if (SAFE_RASTER_DATA_IMAGE_URL.test(rawSrc.trim())) {
        replacements.set(rawSrc, rawSrc.trim())
        return
      }
      const image = sourcePath ? await readWriteImageResource({ src: rawSrc.replaceAll('&amp;', '&'), sourcePath, workspaceRoot }) : null
      if (!image && strictImages) throw Object.assign(new Error('A document image could not be read within the authorized workspace.'), { code: 'write_export_image_unavailable' })
      replacements.set(rawSrc, image ? `data:${image.mimeType};base64,${image.data.toString('base64')}` : '')
    })
  )

  return html.replace(LOCAL_IMAGE_PATTERN, (fullMatch, prefix, rawSrc, suffix) => {
    return `${prefix}${replacements.get(rawSrc) ?? ''}${suffix}`
  })
}

function renderPlainTextFragment(content: string): string {
  return renderToStaticMarkup(
    createElement(
      'pre',
      {
        className: 'plain-text'
      },
      content
    )
  )
}

async function renderMarkdownFragment(content: string, sourcePath: string, workspaceRoot?: string): Promise<string> {
  const markdown = createWriteMarkdownIt({ html: false, linkify: false })
  const env = {}
  const tokens = markdown.parse(content, env)
  const headings = assignWriteExportHeadings(tokens)
  for (const token of tokens) {
    if (token.type === 'heading_open') {
      const heading = headings.get(token.attrGet('id') ?? '')
      if (heading) token.attrSet('id', heading.htmlId)
    }
  }
  const prepareLinks = async (items: typeof tokens): Promise<void> => {
    for (const token of items) {
      if (token.type === 'link_open') {
        let href = await resolveWriteExportLink({ href: token.attrGet('href') ?? '', sourcePath, workspaceRoot })
        let fragmentExists = true
        if (href?.startsWith('#')) {
          try {
            const heading = headings.get(decodeURIComponent(href.slice(1)))
            fragmentExists = !!heading
            if (heading) href = `#${encodeURI(heading.htmlId)}`
          } catch { fragmentExists = false }
        }
        if (href && fragmentExists) token.attrSet('href', href)
        else token.attrs = token.attrs?.filter(([name]) => name !== 'href') ?? null
      }
      if (token.children) await prepareLinks(token.children)
    }
  }
  await prepareLinks(tokens)
  const SAFE_RASTER_DATA_IMAGE_URL = /^data:image\/(?:png|jpeg|jpg|gif|webp|bmp);base64,[A-Za-z0-9+/=\s]+$/i
  const image = markdown.renderer.rules.image!
  markdown.renderer.rules.image = (tokens, index, options, env, renderer) => {
    const src = (tokens[index].attrGet('src') ?? '').trim()
    if (SAFE_RASTER_DATA_IMAGE_URL.test(src)) {
      tokens[index].attrSet('src', src)
    } else if (/^https?:\/\//i.test(src) || /^data:/i.test(src)) {
      tokens[index].attrSet('src', '')
    } else {
      tokens[index].attrSet('src', resolveWriteMarkdownResource(src, sourcePath) ?? '')
    }
    return image(tokens, index, options, env, renderer)
  }
  let fragment = markdown.renderer.render(tokens, markdown.options, env)
  const placeholders = [...fragment.matchAll(/<div class="write-mermaid" data-write-mermaid="([^"]*)"><pre>[\s\S]*?<\/pre><\/div>/g)]
  if (placeholders.length) {
    const sources = placeholders.map((match) => decodeURIComponent(match[1]))
    const diagrams = await renderWriteMermaidDiagrams(sources)
    placeholders.forEach((match, index) => {
      const diagram = diagrams.get(sources[index])
      const replacement = diagram
        ? `<figure class="write-mermaid">${diagram.svg}</figure>`
        : `<figure class="write-mermaid"><p class="write-mermaid-error">Mermaid 图表未能绘制，保留原始代码。</p><pre><code class="language-mermaid">${escapeHtml(sources[index])}</code></pre></figure>`
      fragment = fragment.replace(match[0], () => replacement)
    })
  }
  return fragment
}

const RICH_TEXT_INLINE_STYLES: Record<string, string> = {
  h1: 'margin:1.35em 0 0.6em;font-size:1.85em;line-height:1.25;font-weight:700;color:#0f172a;border-bottom:1px solid #e5e7eb;padding-bottom:0.28em;',
  h2: 'margin:1.3em 0 0.55em;font-size:1.45em;line-height:1.28;font-weight:700;color:#0f172a;border-bottom:1px solid #edf2f7;padding-bottom:0.22em;',
  h3: 'margin:1.15em 0 0.5em;font-size:1.2em;line-height:1.32;font-weight:700;color:#0f172a;',
  h4: 'margin:1em 0 0.45em;font-size:1.06em;line-height:1.35;font-weight:700;color:#0f172a;',
  h5: 'margin:0.95em 0 0.4em;font-size:1em;line-height:1.35;font-weight:700;color:#0f172a;',
  h6: 'margin:0.95em 0 0.4em;font-size:0.95em;line-height:1.35;font-weight:700;color:#475569;',
  p: 'margin:0 0 0.9em;line-height:1.72;color:#111827;',
  ul: 'margin:0 0 0.9em;padding-left:1.5em;line-height:1.72;color:#111827;',
  ol: 'margin:0 0 0.9em;padding-left:1.5em;line-height:1.72;color:#111827;',
  li: 'margin:0.25em 0;',
  blockquote: 'margin:0 0 1em;padding:0.45em 0.95em;border-left:4px solid #3b82f6;background:#f8fafc;color:#475569;',
  pre: 'margin:0 0 1em;padding:12px 14px;border-radius:8px;background:#f3f4f6;border:1px solid #e5e7eb;overflow-x:auto;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:13px;line-height:1.55;color:#111827;',
  code: 'padding:0.15em 0.35em;border-radius:4px;background:#eef2f7;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:0.9em;color:#111827;',
  table: 'width:100%;border-collapse:collapse;margin:0 0 1em;font-size:14px;',
  th: 'border:1px solid #cbd5e1;padding:7px 10px;background:#f3f6fa;font-weight:600;text-align:left;color:#0f172a;',
  td: 'border:1px solid #cbd5e1;padding:7px 10px;text-align:left;color:#111827;',
  hr: 'border:none;border-top:1px solid #cbd5e1;margin:1.3em 0;',
  img: 'max-width:100%;height:auto;border-radius:6px;'
}

/**
 * Adds inline CSS styles onto semantic HTML tags so pasting into WeChat Official
 * Account, Feishu, Notion, and Word retains headings, tables, blockquotes and code.
 */
export function inlineRichTextStyles(html: string): string {
  // Strip inline-code background inside <pre><code> so code blocks stay clean.
  const styled = html.replace(
    /<(h[1-6]|p|ul|ol|li|blockquote|pre|code|table|th|td|hr|img)(\b[^>]*?)(\/?)>/gi,
    (fullMatch, rawTag: string, attrs: string, selfClose: string) => {
      const tag = rawTag.toLowerCase()
      const rule = RICH_TEXT_INLINE_STYLES[tag]
      if (!rule) return fullMatch
      if (/\bstyle\s*=/i.test(attrs)) {
        return `<${rawTag}${attrs.replace(/\bstyle=(["'])([\s\S]*?)\1/i, (_m, q: string, existing: string) => `style=${q}${rule}${existing}${q}`)}${selfClose}>`
      }
      return `<${rawTag}${attrs} style="${rule}"${selfClose}>`
    }
  )
  return styled.replace(
    /(<pre\b[^>]*>\s*<code\b[^>]*?)\s+style="[^"]*"/gi,
    '$1 style="padding:0;background:transparent;font-family:inherit;font-size:inherit;color:inherit;"'
  )
}

export async function buildWriteClipboardHtmlFragment(options: {
  sourcePath: string
  content: string
  workspaceRoot?: string
  strictImages?: boolean
  inlineStyles?: boolean
}): Promise<string> {
  const frontmatter = parseMarkdownFrontmatter(options.content)
  const fragment = isMarkdownFile(options.sourcePath)
    ? await renderMarkdownFragment(frontmatter.endOffset ? frontmatter.body : options.content, options.sourcePath, options.workspaceRoot)
    : renderPlainTextFragment(options.content)
  const inlinedImages = await inlineLocalImagesInHtml(fragment, options.sourcePath, options.workspaceRoot, options.strictImages)
  const body = options.inlineStyles ? inlineRichTextStyles(inlinedImages) : inlinedImages
  const mathStyles = body.includes('class="katex"') ? `<style>${await loadWriteMathExportCss()}</style>` : ''
  return `<article class="markdown-body">${mathStyles}${body}</article>`
}

export function buildWriteExportFileName(sourcePath: string, format: WriteExportFormat): string {
  return `${basenameWithoutExtension(sourcePath)}${exportExtension(format)}`
}

function twipsToMm(twips: number): string {
  return `${(twips / 56.6929).toFixed(1)}mm`
}

function cssFontStack(style: ExportElementStyle, fallbackGeneric: 'serif' | 'sans-serif' | 'monospace' = 'serif'): string {
  const parts = [style.fontFamilyAscii, style.fontFamilyEastAsia]
    .map((f) => f.trim())
    .filter(Boolean)
    .map((f) => `"${f.replaceAll('"', '')}"`)
  return [...parts, fallbackGeneric].join(', ')
}

function cssLineHeight(style: ExportElementStyle): string {
  switch (style.lineSpacingType) {
    case 'single': return '1.15'
    case '1.5': return '1.5'
    case 'double': return '2.0'
    case 'fixed':
    case 'atLeast':
      return `${Math.max(style.fontSize, style.lineSpacingValue)}pt`
    case 'multiple':
      return String(Math.max(1, style.lineSpacingValue))
    default:
      return '1.5'
  }
}

function cssAlignment(alignment: ExportElementStyle['alignment']): string {
  return alignment === 'both' ? 'justify' : alignment
}

function cssElementRule(selector: string, style: ExportElementStyle, generic: 'serif' | 'sans-serif' | 'monospace' = 'serif'): string {
  const indentRule = style.indentationType === 'firstLine' && style.indentationValue > 0
    ? `text-indent: ${style.indentationValue}em;`
    : style.indentationType === 'hanging' && style.indentationValue > 0
      ? `padding-left: ${style.indentationValue}em; text-indent: -${style.indentationValue}em;`
      : 'text-indent: 0;'
  return [
    `${selector} {`,
    `  font-family: ${cssFontStack(style, generic)};`,
    `  font-size: ${style.fontSize}pt;`,
    `  color: #${style.color};`,
    `  font-weight: ${style.bold ? '700' : '400'};`,
    `  font-style: ${style.italic ? 'italic' : 'normal'};`,
    `  line-height: ${cssLineHeight(style)};`,
    `  text-align: ${cssAlignment(style.alignment)};`,
    `  margin-top: ${style.spacingBefore}em;`,
    `  margin-bottom: ${style.spacingAfter}em;`,
    `  ${indentRule}`,
    '}'
  ].join('\n')
}

function escapeCssContent(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', ' ')
}

function stringFrontmatterMeta(data: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const val = data[key]
    if (typeof val === 'string' && val.trim()) return val.trim()
    if (Array.isArray(val) && typeof val[0] === 'string' && val[0].trim()) return val[0].trim()
  }
  return ''
}

function buildTemplateExportCss(template: ExportStyleTemplate, headerLabel: string): string {
  const mTop = twipsToMm(template.pageLayout.marginTop)
  const mRight = twipsToMm(template.pageLayout.marginRight)
  const mBottom = twipsToMm(template.pageLayout.marginBottom)
  const mLeft = twipsToMm(template.pageLayout.marginLeft)
  const h4Style = resolveH4Style(template)
  const headerFooterCss = template.includeHeaderFooter
    ? `
    @top-right {
      content: "${escapeCssContent(headerLabel)}";
      font-size: 9pt;
      color: #64748b;
      border-bottom: 0.5pt solid #cbd5e1;
      padding-bottom: 4pt;
    }
    @bottom-center {
      content: "第 " counter(page) " 页 共 " counter(pages) " 页";
      font-size: 9pt;
      color: #64748b;
      border-top: 0.5pt solid #cbd5e1;
      padding-top: 4pt;
    }`
    : ''

  const threeLineCss = template.threeLineTable
    ? `
  .markdown-body table {
    border-top: 1.5pt solid #1e293b;
    border-bottom: 1.5pt solid #1e293b;
    border-left: none;
    border-right: none;
  }
  .markdown-body th,
  .markdown-body td {
    border: none;
  }
  .markdown-body thead th,
  .markdown-body tr:first-child th {
    background: transparent;
    border-bottom: 0.75pt solid #1e293b;
    text-align: center;
  }`
    : ''

  const coverCss = template.includeCoverPage
    ? `
  .engineering-cover-page {
    min-height: 230mm;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    page-break-after: always;
    break-after: page;
    padding-bottom: 12mm;
  }
  .engineering-cover-code {
    text-align: right;
    font-size: 10.5pt;
    color: #475569;
  }
  .engineering-cover-title {
    text-align: center;
    font-family: ${cssFontStack(template.styles.h1)};
    font-size: 22pt;
    font-weight: 700;
    color: #0f172a;
    margin: 22mm 0 6mm;
    line-height: 1.35;
  }
  .engineering-cover-org {
    text-align: center;
    font-size: 13pt;
    color: #334155;
    margin-bottom: 14mm;
  }
  .engineering-cover-section-label {
    font-size: 10.5pt;
    font-weight: 700;
    color: #1e293b;
    margin: 6mm 0 2.5mm;
  }
  .engineering-cover-table {
    width: 100%;
    border-collapse: collapse;
    font-family: ${cssFontStack(template.styles.table)};
    font-size: ${template.styles.table.fontSize}pt;
    margin-bottom: 4mm;
  }
  .engineering-cover-table th,
  .engineering-cover-table td {
    border: 0.75pt solid #475569;
    padding: 5pt 8pt;
    text-align: left;
  }
  .engineering-cover-table th {
    background: #f1f5f9;
    font-weight: 700;
    text-align: center;
  }`
    : ''

  return [
    `  @page { size: A4; margin: ${mTop} ${mRight} ${mBottom} ${mLeft}; ${headerFooterCss} }`,
    `  .document-shell { padding: ${mTop} ${mRight} ${mBottom} ${mLeft}; }`,
    `  body { font-family: ${cssFontStack(template.styles.p)}; font-size: ${template.styles.p.fontSize}pt; color: #${template.styles.p.color}; line-height: ${cssLineHeight(template.styles.p)}; }`,
    cssElementRule('  .markdown-body h1', template.styles.h1),
    cssElementRule('  .markdown-body h2', template.styles.h2),
    cssElementRule('  .markdown-body h3', template.styles.h3),
    cssElementRule('  .markdown-body h4', h4Style),
    '  .markdown-body h1, .markdown-body h2 { border-bottom: none; padding-bottom: 0; }',
    cssElementRule('  .markdown-body p', template.styles.p),
    '  .markdown-body li p, .markdown-body blockquote p, .markdown-body td p, .markdown-body th p { text-indent: 0; }',
    `  .markdown-body table { font-family: ${cssFontStack(template.styles.table)}; font-size: ${template.styles.table.fontSize}pt; line-height: ${cssLineHeight(template.styles.table)}; }`,
    `  .markdown-body pre, .markdown-body code { font-family: ${cssFontStack(template.styles.code, 'monospace')}; font-size: ${template.styles.code.fontSize}pt; }`,
    threeLineCss,
    coverCss
  ].filter(Boolean).join('\n')
}

function buildEngineeringCoverHtml(data: Record<string, unknown>, fallbackTitle: string): string {
  const title = stringFrontmatterMeta(data, 'title', 'projectName') || fallbackTitle
  const projectCode = stringFrontmatterMeta(data, 'projectCode')
  const standard = stringFrontmatterMeta(data, 'standard', 'standards')
  const grade = stringFrontmatterMeta(data, 'grade', 'protectionGrade')
  const organization = stringFrontmatterMeta(data, 'organization')
  const date = stringFrontmatterMeta(data, 'date') || new Date().toISOString().slice(0, 10)
  const version = stringFrontmatterMeta(data, 'version') || 'V1.0（待审稿）'
  const signoffRows = ['编制', '校核', '审核', '批准']
    .map((role) => `<tr><th>${escapeHtml(role)}</th><td></td><td></td><td></td><td></td></tr>`)
    .join('')

  return [
    '<section class="engineering-cover-page" data-engineering-cover="true">',
    `  <div class="engineering-cover-code">${escapeHtml(projectCode ? `文件编号：${projectCode}` : '工程技术文件')}</div>`,
    '  <div>',
    `    <div class="engineering-cover-title">${escapeHtml(title)}</div>`,
    `    <div class="engineering-cover-org">${escapeHtml(organization || '工程监测与测绘技术文件')}</div>`,
    '    <table class="engineering-cover-table">',
    `      <tr><th>项目编号</th><td>${escapeHtml(projectCode || '—')}</td><th>文件版本</th><td>${escapeHtml(version)}</td></tr>`,
    `      <tr><th>执行标准</th><td>${escapeHtml(standard || '—')}</td><th>安全保护等级</th><td>${escapeHtml(grade || '—')}</td></tr>`,
    `      <tr><th>编制单位</th><td>${escapeHtml(organization || '（待填写）')}</td><th>编制日期</th><td>${escapeHtml(date)}</td></tr>`,
    '    </table>',
    '  </div>',
    '  <div>',
    '    <div class="engineering-cover-section-label">签署栏（须由专业工程师人工复核签字确认）</div>',
    '    <table class="engineering-cover-table">',
    '      <thead><tr><th>签署角色</th><th>姓名</th><th>执业资格 / 职称</th><th>日期</th><th>签字</th></tr></thead>',
    `      <tbody>${signoffRows}</tbody>`,
    '    </table>',
    '    <div class="engineering-cover-section-label">文档修订记录</div>',
    '    <table class="engineering-cover-table">',
    '      <thead><tr><th>版本号</th><th>修订日期</th><th>修订说明</th><th>修订人</th></tr></thead>',
    `      <tbody><tr><td>${escapeHtml(version)}</td><td>${escapeHtml(date)}</td><td>初始编制稿（待专业校审）</td><td></td></tr></tbody>`,
    '    </table>',
    '  </div>',
    '</section>'
  ].join('\n')
}

export async function buildWriteExportHtmlDocument(options: {
  sourcePath: string
  content: string
  title?: string
  wordCompatible?: boolean
  workspaceRoot?: string
  strictImages?: boolean
  template?: ExportStyleTemplate
}): Promise<string> {
  const frontmatter = parseMarkdownFrontmatter(options.content)
  const title = options.title?.trim() || basenameWithoutExtension(options.sourcePath)
  const docTitle = options.template?.includeCoverPage
    ? (stringFrontmatterMeta(frontmatter.data, 'title', 'projectName') || title)
    : title
  const projectCode = stringFrontmatterMeta(frontmatter.data, 'projectCode')
  const headerLabel = projectCode ? `${projectCode} | ${docTitle}` : docTitle
  const body = await buildWriteClipboardHtmlFragment({
    sourcePath: options.sourcePath,
    workspaceRoot: options.workspaceRoot,
    content: options.content,
    strictImages: options.strictImages
  })
  const coverHtml = options.template?.includeCoverPage
    ? buildEngineeringCoverHtml(frontmatter.data, docTitle)
    : ''
  const templateCss = options.template
    ? `\n${buildTemplateExportCss(options.template, headerLabel)}`
    : ''
  const namespaces = options.wordCompatible
    ? ' xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word"'
    : ''

  return [
    '<!DOCTYPE html>',
    `<html lang="zh-CN"${namespaces}>`,
    '<head>',
    '  <meta charset="utf-8" />',
    '  <meta name="viewport" content="width=device-width, initial-scale=1" />',
    '  <meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; font-src data:; style-src \'unsafe-inline\'; connect-src \'none\'; object-src \'none\'; base-uri \'none\'; form-action \'none\'" />',
    `  <title>${escapeHtml(docTitle)}</title>`,
    `  <style>${EXPORT_CSS}${templateCss}</style>`,
    '</head>',
    '<body>',
    '  <main class="document-shell">',
    ...(coverHtml ? [`    ${coverHtml}`] : []),
    `    ${body}`,
    '  </main>',
    '</body>',
    '</html>'
  ].join('\n')
}

export async function copyWriteDocumentAsRichText(
  payload: WriteRichClipboardPayload
): Promise<WriteRichClipboardResult> {
  try {
    const resolved = await resolveWorkspaceFile({
      path: payload.path,
      workspaceRoot: payload.workspaceRoot
    })
    if (!resolved.ok) {
      return {
        ok: false,
        message: resolved.message
      }
    }

    const html = await buildWriteClipboardHtmlFragment({
      sourcePath: resolved.path,
      workspaceRoot: payload.workspaceRoot,
      content: payload.content,
      inlineStyles: true
    })

    clipboard.write({
      html,
      text: payload.content
    })

    return {
      ok: true,
      copiedAt: new Date().toISOString()
    }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function renderWriteExportHtmlToPdf(html: string, options: { strictImages?: boolean } = {}): Promise<Buffer> {
  const tempDir = await mkdtemp(join(tmpdir(), 'kun-export-'))
  const tempHtmlPath = join(tempDir, 'document.html')
  await writeFile(tempHtmlPath, html, 'utf8')

  const hiddenWindow = new BrowserWindow({
    show: false,
    backgroundColor: '#ffffff',
    webPreferences: {
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
      partition: `workwise-export-${randomUUID()}`
    }
  })

  const requestFilter = { urls: ['*://*/*', 'http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }
  const denyNetwork = (_details: Electron.OnBeforeRequestListenerDetails, callback: (response: Electron.CallbackResponse) => void): void => callback({ cancel: true })
  hiddenWindow.webContents.session.webRequest.onBeforeRequest(requestFilter, denyNetwork)
  hiddenWindow.webContents.session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
  hiddenWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  const denyNavigation = (event: Electron.Event, url: string): void => {
    if (url !== pathToFileURL(tempHtmlPath).href) event.preventDefault()
  }
  hiddenWindow.webContents.on('will-navigate', denyNavigation)
  hiddenWindow.webContents.on('will-redirect', denyNavigation)

  try {
    await hiddenWindow.loadURL(pathToFileURL(tempHtmlPath).href)
    await hiddenWindow.webContents.executeJavaScript(`
      Promise.all([
        document.fonts?.ready ?? Promise.resolve(),
        Promise.all(
          Array.from(document.images).map((image) => {
            if (image.complete) return Promise.resolve()
            return new Promise((resolve) => {
              const done = () => resolve(undefined)
              image.addEventListener('load', done, { once: true })
              image.addEventListener('error', done, { once: true })
            })
          })
        )
      ]).then(() => {
        if (${options.strictImages === true} && Array.from(document.images).some(image => !image.complete || image.naturalWidth < 1 || image.naturalHeight < 1)) {
          throw new Error('A document image could not be decoded for PDF export.')
        }
      })
    `)
    await delay(120)
    const pdf = await hiddenWindow.webContents.printToPDF({
      printBackground: true,
      preferCSSPageSize: true
    })
    return Buffer.from(pdf)
  } finally {
    hiddenWindow.webContents.removeListener('will-navigate', denyNavigation)
    hiddenWindow.webContents.removeListener('will-redirect', denyNavigation)
    if (!hiddenWindow.isDestroyed()) hiddenWindow.destroy()
    await rm(tempDir, { recursive: true, force: true })
  }
}

async function showExportSaveDialog(
  sourcePath: string,
  format: WriteExportFormat,
  parentWindow?: BrowserWindow | null
): Promise<Electron.SaveDialogReturnValue> {
  const options: Electron.SaveDialogOptions = {
    title: 'Export document',
    defaultPath: defaultExportPath(sourcePath, format),
    filters: [exportDialogFilter(format)]
  }
  return parentWindow
    ? dialog.showSaveDialog(parentWindow, options)
    : dialog.showSaveDialog(options)
}

export async function exportWriteDocument(
  payload: WriteExportPayload,
  options?: {
    parentWindow?: BrowserWindow | null
    /** 用户自定义导出模板列表（来自设置），用于 docx 导出解析模板 */
    userExportTemplates?: ExportStyleTemplate[]
    /** 默认导出模板 id（来自设置） */
    defaultExportTemplateId?: string
  }
): Promise<WriteExportResult> {
  try {
    const resolved = await resolveWorkspaceFile({
      path: payload.path,
      workspaceRoot: payload.workspaceRoot
    })
    if (!resolved.ok) {
      return {
        ok: false,
        canceled: false,
        message: resolved.message
      }
    }

    const sourcePath = resolved.path
    const exportDialogResult = await showExportSaveDialog(sourcePath, payload.format, options?.parentWindow)
    if (exportDialogResult.canceled || !exportDialogResult.filePath) {
      return {
        ok: false,
        canceled: true
      }
    }

    const targetPath = ensureExportExtension(exportDialogResult.filePath, payload.format)
    const title = basenameWithoutExtension(sourcePath)
    const effectiveTemplateId = payload.templateId ?? options?.defaultExportTemplateId
    const resolvedTemplate = resolveExportTemplate(
      effectiveTemplateId,
      options?.userExportTemplates,
      payload.styleOverride
    )
    const useTemplateForHtml = payload.format === 'pdf' || Boolean(payload.templateId || payload.styleOverride)
    const html = payload.format === 'docx' ? '' : await buildWriteExportHtmlDocument({
      sourcePath,
      workspaceRoot: payload.workspaceRoot,
      content: payload.content,
      title,
      wordCompatible: payload.format === 'doc',
      ...(useTemplateForHtml ? { template: resolvedTemplate } : {})
    })

    if (payload.format === 'html' || payload.format === 'doc') {
      await durableWriteFile(targetPath, html)
    } else if (payload.format === 'docx') {
      if (isMarkdownFile(sourcePath)) {
        await durableWriteFile(targetPath, await buildDocxFromMarkdown({
          sourcePath,
          workspaceRoot: payload.workspaceRoot,
          content: payload.content,
          title,
          template: resolvedTemplate
        }))
      } else {
        await durableWriteFile(targetPath, await buildDocxFromMarkdown({
          sourcePath,
          workspaceRoot: payload.workspaceRoot,
          content: payload.content,
          title,
          plainText: true,
          template: resolvedTemplate
        }))
      }
    } else {
      await durableWriteFile(targetPath, await renderWriteExportHtmlToPdf(html))
    }

    return {
      ok: true,
      path: targetPath,
      format: payload.format,
      exportedAt: new Date().toISOString()
    }
  } catch (error) {
    return {
      ok: false,
      canceled: false,
      message: error instanceof Error ? error.message : String(error)
    }
  }
}
