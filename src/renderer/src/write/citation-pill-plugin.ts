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

export type StandardCitationAuditStatus =
  | 'verified_active'
  | 'verified_standard_clause_unindexed'
  | 'verified_public_kb'
  | 'superseded'
  | 'unverified_fabricated'

export interface StandardCitationAuditMeta {
  status: StandardCitationAuditStatus
  title?: string
  replacementCode?: string
  replacementTitle?: string
  message?: string
}

export const setCitationSourcesEffect = StateEffect.define<Record<string, CitationSourceMeta>>()
export const setStandardAuditEffect = StateEffect.define<Record<string, StandardCitationAuditMeta>>()

export const citationSourcesField = StateField.define<Record<string, CitationSourceMeta>>({
  create: () => ({}),
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setCitationSourcesEffect)) return effect.value
    }
    return value
  }
})

export const standardAuditField = StateField.define<Record<string, StandardCitationAuditMeta>>({
  create: () => ({}),
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setStandardAuditEffect)) return effect.value
    }
    return value
  }
})

/** Zero-latency local map of the 12 superseded engineering standards so inline editor pills flag obsolete codes immediately. */
const BUILTIN_SUPERSEDED_STANDARDS: Readonly<Record<string, StandardCitationAuditMeta>> = {
  'GB 50026-2007': { status: 'superseded', title: '工程测量规范', replacementCode: 'GB 50026-2020', replacementTitle: '工程测量标准', message: '已废止，自 2021-06-01 起由 GB 50026-2020 替代。' },
  'TB 10601-2009': { status: 'superseded', title: '高速铁路工程测量规范', replacementCode: 'TB 10601-2022', replacementTitle: '高速铁路工程测量规范', message: '已废止，自 2023-03-01 起由 TB 10601-2022 替代。' },
  'TB 10101-2009': { status: 'superseded', title: '铁路工程测量规范', replacementCode: 'TB 10101-2018', replacementTitle: '铁路工程测量规范', message: '已废止，由现行行业标准 TB 10101-2018 替代。' },
  'GB 50308-2008': { status: 'superseded', title: '城市轨道交通工程测量规范', replacementCode: 'GB/T 50308-2017', replacementTitle: '城市轨道交通工程测量规范', message: '已废止，自 2018-04-01 起由 GB/T 50308-2017 替代。' },
  'GB 50497-2009': { status: 'superseded', title: '建筑基坑工程监测技术规范', replacementCode: 'GB 50497-2019', replacementTitle: '建筑基坑工程监测技术标准', message: '已废止，自 2020-02-01 起由 GB 50497-2019 替代。' },
  'JGJ 8-2007': { status: 'superseded', title: '建筑变形测量规范', replacementCode: 'JGJ 8-2016', replacementTitle: '建筑变形测量规范', message: '已废止，由 JGJ 8-2016 替代。' },
  'GB/T 24356-2009': { status: 'superseded', title: '测绘成果质量检查与验收', replacementCode: 'GB/T 24356-2023', replacementTitle: '测绘成果质量检查与验收', message: '已废止，自 2023-12-01 起由 GB/T 24356-2023 替代。' },
  'JGJ 120-99': { status: 'superseded', title: '建筑基坑支护技术规程', replacementCode: 'JGJ 120-2012', replacementTitle: '建筑基坑支护技术规程', message: '已废止，自 2012-10-01 起由 JGJ 120-2012 替代。' },
  'GB 50330-2002': { status: 'superseded', title: '建筑边坡工程技术规范', replacementCode: 'GB 50330-2013', replacementTitle: '建筑边坡工程技术规范', message: '已废止，自 2014-06-01 起由 GB 50330-2013 替代。' },
  'JGJ 94-94': { status: 'superseded', title: '建筑桩基技术规范', replacementCode: 'JGJ 94-2008', replacementTitle: '建筑桩基技术规范', message: '已废止，由现行行业标准 JGJ 94-2008 替代。' },
  'GB 50007-2002': { status: 'superseded', title: '建筑地基基础设计规范', replacementCode: 'GB 50007-2011', replacementTitle: '建筑地基基础设计规范', message: '已废止，自 2012-08-01 起由 GB 50007-2011 替代。' },
  'GB 50021-2001': { status: 'superseded', title: '岩土工程勘察规范', replacementCode: 'GB 50021-2001(2009)', replacementTitle: '岩土工程勘察规范', message: '原版已由 2009 年局部修订版 GB 50021-2001(2009) 替代。' }
}

export function normalizeInlineStandardCode(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/[—–−]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^(T\/CECS|DG\/TJ|GB\/T|GB|TB\/T|TB|CJJ\/T|CJJ|CJ\/T|CJ|JGJ\/T|JGJ|JTG\/T|JTG|JTS\/T|JTS|JTJ|DL\/T|DL|YD\/T|SL\/T|SL|CH\/T|CH|CECS|DB\d{2}\/T|DB\d{2}|Q\/CR)\s*(\d)/i, (_m, prefix: string, digit: string) => `${prefix.toUpperCase()} ${digit}`)
    .replace(/\s*-\s*/g, '-')
    .replace(/（(\d{4}(?:年版)?)）/g, '($1)')
    .replace(/\(\s*(\d{4})\s*年版\s*\)/g, '($1)')
    .trim()
}

function isPlausibleInlineStandardCode(normalized: string): boolean {
  const m = normalized.match(/^GB\s+(\d+)$/)
  if (m && m[1]!.length < 4) return false
  return true
}

export function getBuiltinSupersededStandard(standardCode: string): StandardCitationAuditMeta | undefined {
  return BUILTIN_SUPERSEDED_STANDARDS[normalizeInlineStandardCode(standardCode)]
}

function lookupStandardAuditMeta(
  audits: Record<string, StandardCitationAuditMeta>,
  standardCode?: string
): StandardCitationAuditMeta | undefined {
  if (!standardCode) return undefined
  const key = normalizeInlineStandardCode(standardCode)
  return audits[key] ?? audits[standardCode] ?? BUILTIN_SUPERSEDED_STANDARDS[key]
}

// Recognizes:
// 1. [path/to/file.pdf#p12] or [path/to/file.pdf#page=12]
// 2. [path/to/file.md:42] or [data/survey.csv:10-20]
// 3. Engineering standards (including 2-digit legacy years, em-dashes, regional DG/TJ & DBxx/T, and (2009) revisions):
//    GB 50911-2013, GB/T 50026-2020, GB 50026—2007, GB 50021-2001(2009), JGJ 120-99, DG/TJ 08-2001-2016,
//    DB33/T 1139-2017, T/CECS 100-2020, TB 10601, CJJ/T 8-2011, Q/CR 9218
const PDF_CITATION_RE = /\[([^\]\n:#]+?\.pdf)#(?:p|page=?)(\d+)\]/gi
const FILE_LINE_CITATION_RE = /\[([^\]\n:#]+?\.[a-zA-Z0-9]{1,8}):(\d+)(?:-(\d+))?\]/g
const STANDARD_CODE_RE =
  /(?<![A-Za-z0-9/])((?:DG\/TJ\s*\d{2}[-—–−]\d{1,6}(?:[-—–−]\d{4})?|T\/CECS\s*\d{1,6}(?:[-—–−](?:\d{4}|\d{2}))?|(?:JGJ\/T|JGJ|SL\/T|SL)\s*\d{1,6}(?:[-—–−](?:\d{4}|\d{2}))?(?:[（(]\d{4}(?:年版)?[）)])?|(?:GB\/T|GB|TB\/T|TB|CJJ\/T|CJJ|CJ\/T|CJ|JTG\/T|JTG|JTS\/T|JTS|JTJ|DL\/T|DL|YD\/T|CH\/T|CH|CECS|DB\d{2}\/T|DB\d{2}|Q\/CR)\s*\d{1,6}(?:\.\d+)?(?:[-—–−](?:\d{4}|\d{2}))?(?:[（(]\d{4}(?:年版)?[）)])?))(?![A-Za-z0-9])/gi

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
    const normalized = normalizeInlineStandardCode(match[1]!)
    if (!isPlausibleInlineStandardCode(normalized)) continue
    addIfFree({
      kind: 'standard',
      from,
      to,
      raw: match[0],
      label: normalized,
      standardCode: normalized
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
    readonly auditMeta: StandardCitationAuditMeta | undefined,
    readonly onClick?: (citation: CitationMatch, sourceMeta?: CitationSourceMeta, anchorRect?: DOMRect) => void
  ) {
    super()
  }

  override eq(other: CitationPillWidget): boolean {
    return (
      other.citation.raw === this.citation.raw &&
      other.citation.from === this.citation.from &&
      other.sourceMeta?.drifted === this.sourceMeta?.drifted &&
      other.sourceMeta?.excerpt === this.sourceMeta?.excerpt &&
      other.auditMeta?.status === this.auditMeta?.status &&
      other.auditMeta?.replacementCode === this.auditMeta?.replacementCode
    )
  }

  override toDOM(): HTMLElement {
    const button = document.createElement('button')
    button.type = 'button'
    const drifted = Boolean(this.sourceMeta?.drifted)
    const isSuperseded = this.citation.kind === 'standard' && this.auditMeta?.status === 'superseded'
    const isUnverified = this.citation.kind === 'standard' && this.auditMeta?.status === 'unverified_fabricated'
    button.className = [
      'cm-citation-pill',
      `cm-citation-pill-${this.citation.kind}`,
      drifted ? 'cm-citation-pill-drifted' : '',
      isSuperseded ? 'cm-citation-pill-superseded' : '',
      isUnverified ? 'cm-citation-pill-unverified' : ''
    ]
      .filter(Boolean)
      .join(' ')
    button.dataset.citationKind = this.citation.kind
    button.dataset.citationRaw = this.citation.raw
    if (this.citation.targetPath) button.dataset.citationPath = this.citation.targetPath
    if (this.citation.page !== undefined) button.dataset.citationPage = String(this.citation.page)
    if (this.citation.line !== undefined) button.dataset.citationLine = String(this.citation.line)
    if (this.citation.standardCode) button.dataset.citationStandard = this.citation.standardCode
    if (this.auditMeta?.status) button.dataset.citationStatus = this.auditMeta.status
    if (this.auditMeta?.replacementCode) button.dataset.citationReplacement = this.auditMeta.replacementCode
    if (drifted) button.dataset.citationDrifted = 'true'

    const icon = document.createElement('span')
    icon.className = 'cm-citation-pill-icon'
    icon.setAttribute('aria-hidden', 'true')
    icon.textContent =
      this.citation.kind === 'pdf-page'
        ? 'PDF'
        : isSuperseded
          ? '已废止'
          : isUnverified
            ? '未核验'
            : this.citation.kind === 'standard'
              ? '规范'
              : '源'
    button.appendChild(icon)

    const label = document.createElement('span')
    label.className = isSuperseded || isUnverified
      ? 'cm-citation-pill-label cm-citation-pill-label-wavy'
      : 'cm-citation-pill-label'
    label.textContent = this.citation.label
    button.appendChild(label)

    if (isSuperseded && this.auditMeta?.replacementCode) {
      const replacement = document.createElement('span')
      replacement.className = 'cm-citation-pill-replacement-badge'
      replacement.textContent = `→ ${this.auditMeta.replacementCode}`
      button.appendChild(replacement)
    }

    if (drifted) {
      const badge = document.createElement('span')
      badge.className = 'cm-citation-pill-drift-badge'
      badge.textContent = '来源已变更'
      button.appendChild(badge)
    }

    const tooltipParts: string[] = [this.citation.raw]
    if (isSuperseded) {
      tooltipParts.push(
        this.auditMeta?.replacementCode
          ? `已废止 · 建议替换为 ${this.auditMeta.replacementCode}${this.auditMeta.replacementTitle ? `《${this.auditMeta.replacementTitle}》` : ''}（点击打开规范体检一键升级）`
          : '已废止规范（点击打开规范体检查看替代标准）'
      )
      if (this.auditMeta?.message) tooltipParts.push(this.auditMeta.message)
    } else if (isUnverified) {
      tooltipParts.push('未收录/疑编造标准编号，请点击打开规范体检核实原文。')
      if (this.auditMeta?.message) tooltipParts.push(this.auditMeta.message)
    }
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
      this.onClick?.(this.citation, this.sourceMeta, button.getBoundingClientRect())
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
  '.cm-citation-pill-superseded, .cm-citation-pill-unverified': {
    borderColor: 'rgba(225, 29, 72, 0.55)',
    backgroundColor: 'rgba(225, 29, 72, 0.1)',
    color: '#be123c'
  },
  '.cm-citation-pill-superseded:hover, .cm-citation-pill-unverified:hover': {
    borderColor: 'rgba(225, 29, 72, 0.85)',
    backgroundColor: 'rgba(225, 29, 72, 0.18)'
  },
  '.cm-citation-pill-label-wavy': {
    textDecoration: 'underline wavy rgba(225, 29, 72, 0.85)',
    textUnderlineOffset: '2px'
  },
  '.cm-citation-pill-replacement-badge': {
    marginLeft: '2px',
    padding: '0 4px',
    borderRadius: '4px',
    backgroundColor: 'rgba(16, 185, 129, 0.16)',
    color: '#047857',
    fontSize: '0.8em',
    fontWeight: '700'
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
  '[data-theme="dark"] & .cm-citation-pill-superseded, [data-theme="dark"] & .cm-citation-pill-unverified': {
    color: '#fda4af',
    borderColor: 'rgba(251, 113, 133, 0.55)',
    backgroundColor: 'rgba(225, 29, 72, 0.22)'
  },
  '[data-theme="dark"] & .cm-citation-pill-replacement-badge': {
    backgroundColor: 'rgba(16, 185, 129, 0.24)',
    color: '#6ee7b7'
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
  onCitationClick?: (citation: CitationMatch, sourceMeta?: CitationSourceMeta, anchorRect?: DOMRect) => void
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
          update.startState.field(citationSourcesField) !== update.state.field(citationSourcesField) ||
          update.startState.field(standardAuditField) !== update.state.field(standardAuditField)
        ) {
          this.decorations = this.build(update.view)
        }
      }

      private build(view: EditorView): DecorationSet {
        const sources = view.state.field(citationSourcesField)
        const audits = view.state.field(standardAuditField)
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
          const auditMeta = citation.kind === 'standard'
            ? lookupStandardAuditMeta(audits, citation.standardCode)
            : undefined
          builder.add(
            citation.from,
            citation.to,
            Decoration.replace({
              widget: new CitationPillWidget(citation, meta, auditMeta, options.onCitationClick)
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
    standardAuditField,
    plugin,
    citationPillBaseTheme
  ]
}
