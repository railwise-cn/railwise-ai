import {
  RangeSetBuilder,
  StateEffect,
  StateField,
  type EditorState,
  type Extension
} from '@codemirror/state'
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate
} from '@codemirror/view'

export type CitationKind = 'file-line' | 'pdf-page' | 'standard'

export interface CitationMatch {
  kind: CitationKind
  from: number
  to: number
  raw: string
  label: string
  targetPath?: string
  line?: number
  endLine?: number
  page?: number
  standardCode?: string
}

export interface CitationSourceMeta {
  path: string
  sha256?: string
  currentSha256?: string
  drifted?: boolean
  excerpt?: string
}

export const setCitationSourcesEffect = StateEffect.define<Record<string, CitationSourceMeta>>()

export const citationSourcesField = StateField.define<Record<string, CitationSourceMeta>>({
  create: () => ({}),
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setCitationSourcesEffect)) return effect.value
    }
    return value
  }
})

// Recognizes:
// 1. [path/to/file.pdf#p12] or [path/to/file.pdf#page=12]
// 2. [path/to/file.md:42] or [data/survey.csv:10-20]
// 3. Engineering standards: GB 50911-2013, GB/T 50026-2020, TB 10601, CJJ/T 8-2011, JGJ 8, DB31/T 123, Q/CR 9218
const PDF_CITATION_RE = /\[([^\]\n:#]+?\.pdf)#(?:p|page=?)(\d+)\]/gi
const FILE_LINE_CITATION_RE = /\[([^\]\n:#]+?\.[a-zA-Z0-9]{1,8}):(\d+)(?:-(\d+))?\]/g
const STANDARD_CODE_RE = /\b((?:GB\/T|GB|TB\/T|TB|CJJ\/T|CJJ|JGJ\/T|JGJ|JTJ|JTG|DL\/T|SL|DB\d{2}\/T|DB\d{2}|Q\/CR)\s*\d+(?:\.\d+)?(?:-\d{4})?)\b/g

function computeFencedRanges(text: string): Array<{ from: number; to: number }> {
  const ranges: Array<{ from: number; to: number }> = []
  const fencePattern = /^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[^\n]*(?:\n|$)/gm
  for (const match of text.matchAll(fencePattern)) {
    const start = match.index ?? 0
    ranges.push({ from: start, to: start + match[0].length })
  }
  const inlineCode = /`[^`\n]+`/g
  for (const match of text.matchAll(inlineCode)) {
    const start = match.index ?? 0
    ranges.push({ from: start, to: start + match[0].length })
  }
  return ranges
}

function overlaps(from: number, to: number, ranges: ReadonlyArray<{ from: number; to: number }>): boolean {
  return ranges.some((r) => from < r.to && to > r.from)
}

function shortFileName(path: string): string {
  const normalized = path.replaceAll('\\', '/')
  const idx = normalized.lastIndexOf('/')
  return idx >= 0 ? normalized.slice(idx + 1) : normalized
}

/**
 * Parse provenance citations (`[path:line]`, `[path#pN]`) and Chinese rail/civil
 * engineering standard codes (`GB 50911`, `TB 10601`, `CJJ/T 8`, etc.) in text.
 */
export function parseCitationsInText(text: string): CitationMatch[] {
  if (!text) return []
  const excluded = computeFencedRanges(text)
  const matches: CitationMatch[] = []
  const taken: Array<{ from: number; to: number }> = []

  const addIfFree = (item: CitationMatch): void => {
    if (overlaps(item.from, item.to, excluded) || overlaps(item.from, item.to, taken)) return
    taken.push({ from: item.from, to: item.to })
    matches.push(item)
  }

  for (const match of text.matchAll(PDF_CITATION_RE)) {
    const from = match.index ?? 0
    const to = from + match[0].length
    // Avoid swallowing full markdown links `[file.pdf#p3](url)`
    if (text[to] === '(') continue
    const targetPath = match[1]!.trim()
    const page = Number(match[2])
    if (!targetPath || !Number.isInteger(page) || page < 1) continue
    addIfFree({
      kind: 'pdf-page',
      from,
      to,
      raw: match[0],
      label: `${shortFileName(targetPath)} · P${page}`,
      targetPath,
      page
    })
  }

  for (const match of text.matchAll(FILE_LINE_CITATION_RE)) {
    const from = match.index ?? 0
    const to = from + match[0].length
    if (text[to] === '(') continue
    const targetPath = match[1]!.trim()
    const line = Number(match[2])
    const endLine = match[3] ? Number(match[3]) : undefined
    if (!targetPath || !Number.isInteger(line) || line < 1) continue
    addIfFree({
      kind: 'file-line',
      from,
      to,
      raw: match[0],
      label: `${shortFileName(targetPath)}:${line}${endLine ? `-${endLine}` : ''}`,
      targetPath,
      line,
      ...(endLine ? { endLine } : {})
    })
  }

  for (const match of text.matchAll(STANDARD_CODE_RE)) {
    const from = match.index ?? 0
    const to = from + match[0].length
    const code = match[1]!.replace(/\s+/g, ' ').trim()
    addIfFree({
      kind: 'standard',
      from,
      to,
      raw: match[0],
      label: code,
      standardCode: code
    })
  }

  return matches.sort((a, b) => a.from - b.from)
}

function lookupSourceMeta(
  sources: Record<string, CitationSourceMeta>,
  targetPath?: string
): CitationSourceMeta | undefined {
  if (!targetPath) return undefined
  if (sources[targetPath]) return sources[targetPath]
  const normalized = targetPath.replaceAll('\\', '/').replace(/^\.\//, '')
  if (sources[normalized]) return sources[normalized]
  for (const [key, meta] of Object.entries(sources)) {
    const cleanKey = key.replaceAll('\\', '/').replace(/^\.\//, '')
    if (cleanKey === normalized || cleanKey.endsWith(`/${normalized}`) || normalized.endsWith(`/${cleanKey}`)) {
      return meta
    }
  }
  return undefined
}

class CitationPillWidget extends WidgetType {
  constructor(
    readonly citation: CitationMatch,
    readonly sourceMeta: CitationSourceMeta | undefined,
    readonly onClick?: (citation: CitationMatch, sourceMeta?: CitationSourceMeta) => void
  ) {
    super()
  }

  override eq(other: CitationPillWidget): boolean {
    return (
      other.citation.raw === this.citation.raw &&
      other.citation.from === this.citation.from &&
      other.sourceMeta?.drifted === this.sourceMeta?.drifted &&
      other.sourceMeta?.excerpt === this.sourceMeta?.excerpt
    )
  }

  override toDOM(): HTMLElement {
    const button = document.createElement('button')
    button.type = 'button'
    const drifted = Boolean(this.sourceMeta?.drifted)
    button.className = [
      'cm-citation-pill',
      `cm-citation-pill-${this.citation.kind}`,
      drifted ? 'cm-citation-pill-drifted' : ''
    ]
      .filter(Boolean)
      .join(' ')
    button.dataset.citationKind = this.citation.kind
    button.dataset.citationRaw = this.citation.raw
    if (this.citation.targetPath) button.dataset.citationPath = this.citation.targetPath
    if (this.citation.page !== undefined) button.dataset.citationPage = String(this.citation.page)
    if (this.citation.line !== undefined) button.dataset.citationLine = String(this.citation.line)
    if (this.citation.standardCode) button.dataset.citationStandard = this.citation.standardCode
    if (drifted) button.dataset.citationDrifted = 'true'

    const icon = document.createElement('span')
    icon.className = 'cm-citation-pill-icon'
    icon.setAttribute('aria-hidden', 'true')
    icon.textContent =
      this.citation.kind === 'pdf-page'
        ? 'PDF'
        : this.citation.kind === 'standard'
          ? '规范'
          : '源'
    button.appendChild(icon)

    const label = document.createElement('span')
    label.className = 'cm-citation-pill-label'
    label.textContent = this.citation.label
    button.appendChild(label)

    if (drifted) {
      const badge = document.createElement('span')
      badge.className = 'cm-citation-pill-drift-badge'
      badge.textContent = '来源已变更'
      button.appendChild(badge)
    }

    const tooltipParts: string[] = [this.citation.raw]
    if (this.sourceMeta?.excerpt) tooltipParts.push(`摘录：${this.sourceMeta.excerpt.slice(0, 220)}`)
    if (this.sourceMeta?.sha256) {
      tooltipParts.push(
        drifted
          ? `SHA-256 校验失败（来源已变更：${this.sourceMeta.sha256.slice(0, 10)}）`
          : `SHA-256 已校验：${this.sourceMeta.sha256.slice(0, 10)}`
      )
    }
    button.title = tooltipParts.join('\n')

    button.addEventListener('mousedown', (event) => {
      event.preventDefault()
      event.stopPropagation()
    })
    button.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      this.onClick?.(this.citation, this.sourceMeta)
    })

    return button
  }

  override ignoreEvent(): boolean {
    return true
  }
}

function cursorTouchesRange(state: EditorState, from: number, to: number): boolean {
  for (const range of state.selection.ranges) {
    if (range.from <= to && range.to >= from) return true
  }
  return false
}

const citationPillBaseTheme = EditorView.baseTheme({
  '.cm-citation-pill': {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    margin: '0 2px',
    padding: '0 6px',
    borderRadius: '9999px',
    border: '1px solid rgba(59, 130, 246, 0.35)',
    backgroundColor: 'rgba(59, 130, 246, 0.08)',
    color: '#1d4ed8',
    fontSize: '0.84em',
    fontWeight: '600',
    lineHeight: '1.5',
    verticalAlign: 'baseline',
    cursor: 'pointer',
    transition: 'background-color 120ms ease, border-color 120ms ease'
  },
  '.cm-citation-pill:hover': {
    backgroundColor: 'rgba(59, 130, 246, 0.16)',
    borderColor: 'rgba(59, 130, 246, 0.6)'
  },
  '.cm-citation-pill-standard': {
    borderColor: 'rgba(16, 185, 129, 0.38)',
    backgroundColor: 'rgba(16, 185, 129, 0.09)',
    color: '#047857'
  },
  '.cm-citation-pill-pdf-page': {
    borderColor: 'rgba(139, 92, 246, 0.38)',
    backgroundColor: 'rgba(139, 92, 246, 0.09)',
    color: '#6d28d9'
  },
  '.cm-citation-pill-drifted': {
    borderColor: 'rgba(245, 158, 11, 0.75)',
    backgroundColor: 'rgba(245, 158, 11, 0.14)',
    color: '#b45309'
  },
  '[data-theme="dark"] & .cm-citation-pill': {
    color: '#93c5fd',
    backgroundColor: 'rgba(59, 130, 246, 0.18)'
  },
  '[data-theme="dark"] & .cm-citation-pill-standard': {
    color: '#6ee7b7',
    backgroundColor: 'rgba(16, 185, 129, 0.18)'
  },
  '[data-theme="dark"] & .cm-citation-pill-pdf-page': {
    color: '#c4b5fd',
    backgroundColor: 'rgba(139, 92, 246, 0.2)'
  },
  '[data-theme="dark"] & .cm-citation-pill-drifted': {
    color: '#fcd34d',
    backgroundColor: 'rgba(245, 158, 11, 0.22)'
  },
  '.cm-citation-pill-icon': {
    fontSize: '0.78em',
    opacity: '0.75',
    letterSpacing: '0.02em'
  },
  '.cm-citation-pill-drift-badge': {
    marginLeft: '2px',
    padding: '0 4px',
    borderRadius: '4px',
    backgroundColor: '#f59e0b',
    color: '#ffffff',
    fontSize: '0.78em',
    fontWeight: '700'
  }
})

export function buildCitationPillExtension(options: {
  onCitationClick?: (citation: CitationMatch, sourceMeta?: CitationSourceMeta) => void
} = {}): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet

      constructor(view: EditorView) {
        this.decorations = this.build(view)
      }

      update(update: ViewUpdate): void {
        if (
          update.docChanged ||
          update.selectionSet ||
          update.viewportChanged ||
          update.startState.field(citationSourcesField) !== update.state.field(citationSourcesField)
        ) {
          this.decorations = this.build(update.view)
        }
      }

      private build(view: EditorView): DecorationSet {
        const sources = view.state.field(citationSourcesField)
        const docText = view.state.doc.toString()
        const allCitations = parseCitationsInText(docText)
        if (allCitations.length === 0) return Decoration.none

        const builder = new RangeSetBuilder<Decoration>()
        for (const citation of allCitations) {
          // Reveal raw markdown text when the caret is actively editing inside the citation token.
          if (view.hasFocus && cursorTouchesRange(view.state, citation.from, citation.to)) {
            continue
          }
          const inViewport = view.visibleRanges.some(
            (range) => citation.to >= range.from && citation.from <= range.to
          )
          if (!inViewport) continue

          const meta = lookupSourceMeta(sources, citation.targetPath)
          builder.add(
            citation.from,
            citation.to,
            Decoration.replace({
              widget: new CitationPillWidget(citation, meta, options.onCitationClick)
            })
          )
        }
        return builder.finish()
      }
    },
    {
      decorations: (value) => value.decorations
    }
  )

  return [
    citationSourcesField,
    plugin,
    citationPillBaseTheme
  ]
}
