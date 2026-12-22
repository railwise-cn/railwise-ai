import { useMemo, useState, type DragEvent, type ReactElement } from 'react'
import { parser as markdownParser } from '@lezer/markdown'
import {
  ArrowLeftToLine,
  ArrowRightToLine,
  ChevronLeft,
  ChevronRight,
  Clock,
  GripVertical,
  Image,
  ListTree,
  Table2
} from 'lucide-react'
import { useTranslation } from 'react-i18next'

export interface OutlineHeadingNode {
  id: string
  index: number
  level: 1 | 2 | 3 | 4
  text: string
  line: number
  from: number
  to: number
  /** Exclusive end offset of the entire section (including nested lower-level subsections). */
  sectionEnd: number
}

export interface DocumentMetrics {
  wordCount: number
  cjkCount: number
  latinWordCount: number
  tableCount: number
  figureCount: number
  headingCount: number
  estimatedReviewMinutes: number
}

function stripFrontmatterOffset(content: string): number {
  const match = /^(?:\uFEFF)?---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)(?:\r?\n|$)/.exec(content)
  return match ? match[0].length : 0
}

function lineNumberAtOffset(content: string, offset: number): number {
  let line = 1
  const safe = Math.max(0, Math.min(content.length, offset))
  for (let i = 0; i < safe; i += 1) {
    if (content.charCodeAt(i) === 10) line += 1
  }
  return line
}

/**
 * Parse H1–H4 headings live using `@lezer/markdown` syntax tree, computing exact
 * section block boundaries so drag-and-drop reordering and promote/demote operate
 * atomically on entire sections.
 */
export function parseMarkdownOutline(content: string): OutlineHeadingNode[] {
  if (!content) return []
  const fmEnd = stripFrontmatterOffset(content)
  const body = content.slice(fmEnd)
  const tree = markdownParser.parse(body)
  const rawHeadings: Array<{
    level: 1 | 2 | 3 | 4
    text: string
    from: number
    to: number
    line: number
  }> = []

  tree.iterate({
    enter(node) {
      const name = node.name
      if (
        name === 'ATXHeading1' ||
        name === 'ATXHeading2' ||
        name === 'ATXHeading3' ||
        name === 'ATXHeading4'
      ) {
        const level = Number(name.slice(-1)) as 1 | 2 | 3 | 4
        const absFrom = fmEnd + node.from
        const absTo = fmEnd + node.to
        const rawLine = content.slice(absFrom, absTo)
        const text = rawLine.replace(/^\s*#{1,6}\s+/, '').replace(/\s+#+\s*$/, '').trim()
        if (text) {
          rawHeadings.push({
            level,
            text,
            from: absFrom,
            to: absTo,
            line: lineNumberAtOffset(content, absFrom)
          })
        }
        return false
      }
      return undefined
    }
  })

  return rawHeadings.map((item, index) => {
    let sectionEnd = content.length
    for (let nextIdx = index + 1; nextIdx < rawHeadings.length; nextIdx += 1) {
      if (rawHeadings[nextIdx]!.level <= item.level) {
        sectionEnd = rawHeadings[nextIdx]!.from
        break
      }
    }
    return {
      id: `outline-${index}-${item.line}`,
      index,
      level: item.level,
      text: item.text,
      line: item.line,
      from: item.from,
      to: item.to,
      sectionEnd
    }
  })
}

function ensureTrailingDoubleNewline(block: string): string {
  const trimmed = block.replace(/\n+$/, '')
  return trimmed ? `${trimmed}\n\n` : ''
}

/**
 * Atomically move an entire heading + body section (`sourceIndex`) before or after
 * `targetIndex`. Rejects no-ops and moving a parent section into its own descendant.
 */
export function reorderMarkdownSection(
  content: string,
  sourceIndex: number,
  targetIndex: number,
  position: 'before' | 'after' = 'before'
): string {
  const headings = parseMarkdownOutline(content)
  if (
    sourceIndex < 0 ||
    sourceIndex >= headings.length ||
    targetIndex < 0 ||
    targetIndex >= headings.length ||
    sourceIndex === targetIndex
  ) {
    return content
  }

  const source = headings[sourceIndex]!
  const target = headings[targetIndex]!

  // Cannot drop a section inside itself or its own subsection.
  if (target.from >= source.from && target.from < source.sectionEnd) {
    return content
  }

  const sourceBlock = content.slice(source.from, source.sectionEnd)
  const insertAnchor = position === 'before' ? target.from : target.sectionEnd

  // No-op if the section is already at the exact target boundary.
  if (insertAnchor === source.from || insertAnchor === source.sectionEnd) {
    return content
  }

  const normalizedBlock = ensureTrailingDoubleNewline(sourceBlock)

  if (insertAnchor < source.from) {
    const beforeTarget = content.slice(0, insertAnchor)
    const between = content.slice(insertAnchor, source.from)
    const afterSource = content.slice(source.sectionEnd)
    const prefixSep = beforeTarget && !beforeTarget.endsWith('\n') ? '\n\n' : ''
    return `${beforeTarget}${prefixSep}${normalizedBlock}${between.replace(/^\n+/, '')}${afterSource}`
  }

  const beforeSource = content.slice(0, source.from)
  const between = content.slice(source.sectionEnd, insertAnchor)
  const afterTarget = content.slice(insertAnchor)
  const betweenClean = between.replace(/\n+$/, '')
  const joiner = betweenClean ? `${betweenClean}\n\n` : ''
  const trailing = afterTarget.replace(/^\n+/, '')
  return `${beforeSource}${joiner}${trailing ? normalizedBlock : sourceBlock.replace(/\n+$/, '\n')}${trailing}`
}

/**
 * Batch promote (`delta = -1`) or demote (`delta = +1`) a heading and all nested
 * subheadings within its section block, clamping levels cleanly to H1–H6.
 */
export function adjustSectionHeadingLevels(
  content: string,
  sectionIndex: number,
  delta: -1 | 1
): string {
  const headings = parseMarkdownOutline(content)
  const target = headings[sectionIndex]
  if (!target) return content

  const sectionText = content.slice(target.from, target.sectionEnd)
  const lines = sectionText.split('\n')
  let inFence = false
  let fenceChar = ''
  let fenceLen = 0

  const updatedLines = lines.map((line) => {
    const fence = line.match(/^\s*(`{3,}|~{3,})/)
    if (fence) {
      const marker = fence[1]!
      if (!inFence) {
        inFence = true
        fenceChar = marker[0]!
        fenceLen = marker.length
      } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
        inFence = false
      }
      return line
    }
    if (inFence) return line
    const match = line.match(/^(\s*)(#{1,6})(\s+.*)$/)
    if (!match) return line
    const currentLevel = match[2]!.length
    const nextLevel = Math.max(1, Math.min(6, currentLevel + delta))
    return `${match[1]}${'#'.repeat(nextLevel)}${match[3]}`
  })

  return `${content.slice(0, target.from)}${updatedLines.join('\n')}${content.slice(target.sectionEnd)}`
}

/**
 * Compute engineering document metrics for the outline HUD:
 * CJK + Latin word count, Markdown table count, figure/image count, and estimated review time.
 */
export function computeDocumentMetrics(content: string): DocumentMetrics {
  const fmEnd = stripFrontmatterOffset(content)
  const body = content.slice(fmEnd)
  const withoutCode = body.replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[^\n]*(?:\n|$)/gm, '\n')

  const cjkMatches = withoutCode.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g)
  const cjkCount = cjkMatches ? cjkMatches.length : 0
  const latinMatches = withoutCode.replace(/[\u4e00-\u9fff\u3400-\u4dbf]/g, ' ').match(/[A-Za-z0-9]+(?:[-_.][A-Za-z0-9]+)*/g)
  const latinWordCount = latinMatches ? latinMatches.length : 0
  const wordCount = cjkCount + latinWordCount

  // Count GFM tables by delimiter rows `| --- | --- |`
  const tableDelimiters = withoutCode.match(/^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/gm)
  const tableCount = tableDelimiters ? tableDelimiters.length : 0

  // Count Markdown images + Mermaid diagram fences
  const imageMatches = withoutCode.match(/!\[[^\]]*\]\([^)]+\)/g)
  const mermaidMatches = body.match(/^ {0,3}(?:`{3,}|~{3,})\s*mermaid\b/gim)
  const figureCount = (imageMatches ? imageMatches.length : 0) + (mermaidMatches ? mermaidMatches.length : 0)

  const headingCount = parseMarkdownOutline(content).length
  // Engineering technical review rate: ~350 words/min + 0.5 min per table/figure
  const estimatedReviewMinutes = Math.max(
    1,
    Math.ceil(wordCount / 350 + (tableCount + figureCount) * 0.5)
  )

  return {
    wordCount,
    cjkCount,
    latinWordCount,
    tableCount,
    figureCount,
    headingCount,
    estimatedReviewMinutes
  }
}

type Props = {
  content: string
  activeLine?: number
  readOnly?: boolean
  collapsed?: boolean
  onToggleCollapse?: () => void
  onJumpToLine: (line: number) => void
  onChangeContent: (nextContent: string) => void
}

export function WriteOutlineRail({
  content,
  activeLine = 1,
  readOnly = false,
  collapsed = false,
  onToggleCollapse,
  onJumpToLine,
  onChangeContent
}: Props): ReactElement {
  const { i18n } = useTranslation('common')
  const zh = i18n.language.startsWith('zh')
  const [dragSourceIdx, setDragSourceIdx] = useState<number | null>(null)
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null)
  const [dragPosition, setDragPosition] = useState<'before' | 'after'>('before')

  const headings = useMemo(() => parseMarkdownOutline(content), [content])
  const metrics = useMemo(() => computeDocumentMetrics(content), [content])

  const activeHeadingIndex = useMemo(() => {
    let active = -1
    for (let i = 0; i < headings.length; i += 1) {
      if (headings[i]!.line <= activeLine) active = i
      else break
    }
    return active
  }, [headings, activeLine])

  if (collapsed) {
    return (
      <div
        data-testid="write-outline-rail-collapsed"
        className="flex w-8 shrink-0 flex-col items-center border-r border-ds-border-muted bg-ds-card py-2"
      >
        <button
          type="button"
          onClick={onToggleCollapse}
          title={zh ? '展开文档大纲' : 'Expand outline'}
          aria-label={zh ? '展开文档大纲' : 'Expand outline'}
          className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-ds-faint transition hover:bg-ds-hover hover:text-ds-ink"
        >
          <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.9} />
        </button>
      </div>
    )
  }

  const handleDragStart = (event: DragEvent<HTMLDivElement>, idx: number): void => {
    if (readOnly) return
    setDragSourceIdx(idx)
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', String(idx))
  }

  const handleDragOver = (event: DragEvent<HTMLDivElement>, idx: number): void => {
    if (readOnly || dragSourceIdx === null || dragSourceIdx === idx) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    const rect = event.currentTarget.getBoundingClientRect()
    const pos: 'before' | 'after' = event.clientY > rect.top + rect.height / 2 ? 'after' : 'before'
    setDragOverIdx(idx)
    setDragPosition(pos)
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>, idx: number): void => {
    event.preventDefault()
    if (readOnly) return
    const rawIdx = dragSourceIdx ?? Number(event.dataTransfer.getData('text/plain'))
    setDragSourceIdx(null)
    setDragOverIdx(null)
    if (!Number.isInteger(rawIdx) || rawIdx < 0 || rawIdx === idx) return
    const next = reorderMarkdownSection(content, rawIdx, idx, dragPosition)
    if (next !== content) onChangeContent(next)
  }

  const indentClasses: Record<1 | 2 | 3 | 4, string> = {
    1: 'pl-1.5 font-semibold text-ds-ink',
    2: 'pl-4 font-medium text-ds-ink/90',
    3: 'pl-6 text-ds-muted',
    4: 'pl-8 text-ds-faint'
  }

  return (
    <aside
      data-testid="write-outline-rail"
      aria-label={zh ? '文档大纲导航' : 'Document outline'}
      className="flex h-full min-h-0 w-[224px] shrink-0 flex-col border-r border-ds-border-muted bg-ds-card"
    >
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-ds-border-muted px-3">
        <div className="flex min-w-0 items-center gap-1.5 text-[12px] font-semibold text-ds-ink">
          <ListTree className="h-3.5 w-3.5 shrink-0 text-accent" strokeWidth={1.9} />
          <span className="truncate">{zh ? '大纲与章节' : 'Outline'}</span>
          <span className="rounded bg-ds-subtle px-1.5 py-0.5 font-mono text-[10px] text-ds-faint">
            {headings.length}
          </span>
        </div>
        {onToggleCollapse ? (
          <button
            type="button"
            onClick={onToggleCollapse}
            title={zh ? '收起大纲' : 'Collapse outline'}
            aria-label={zh ? '收起大纲' : 'Collapse outline'}
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-ds-faint transition hover:bg-ds-hover hover:text-ds-ink"
          >
            <ChevronLeft className="h-3.5 w-3.5" strokeWidth={1.9} />
          </button>
        ) : null}
      </div>

      <nav className="min-h-0 flex-1 overflow-y-auto px-1.5 py-2">
        {headings.length === 0 ? (
          <p className="px-2 py-4 text-[11.5px] leading-5 text-ds-faint">
            {zh ? '添加 # 一级至 #### 四级标题后自动生成章节大纲，支持拖拽重排。' : 'Add # to #### headings to build an outline with drag-and-drop section reordering.'}
          </p>
        ) : (
          <div className="space-y-0.5">
            {headings.map((item, idx) => {
              const isActive = idx === activeHeadingIndex
              const isDragTarget = dragOverIdx === idx && dragSourceIdx !== idx
              return (
                <div
                  key={item.id}
                  draggable={!readOnly}
                  data-testid={`outline-item-${idx}`}
                  data-outline-level={item.level}
                  onDragStart={(e) => handleDragStart(e, idx)}
                  onDragOver={(e) => handleDragOver(e, idx)}
                  onDragLeave={() => {
                    if (dragOverIdx === idx) setDragOverIdx(null)
                  }}
                  onDrop={(e) => handleDrop(e, idx)}
                  onDragEnd={() => {
                    setDragSourceIdx(null)
                    setDragOverIdx(null)
                  }}
                  className={`group relative flex items-center gap-1 rounded-lg py-1 pr-1 text-[12px] transition ${indentClasses[item.level]} ${
                    isActive
                      ? 'bg-accent/12 text-accent'
                      : 'hover:bg-ds-hover/70'
                  } ${
                    isDragTarget && dragPosition === 'before'
                      ? 'border-t-2 border-accent'
                      : isDragTarget && dragPosition === 'after'
                        ? 'border-b-2 border-accent'
                        : ''
                  }`}
                >
                  {!readOnly ? (
                    <span
                      className="cursor-grab text-ds-faint/60 opacity-0 transition group-hover:opacity-100"
                      title={zh ? '拖拽整节重排' : 'Drag section to reorder'}
                      aria-hidden="true"
                    >
                      <GripVertical className="h-3 w-3" />
                    </span>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => onJumpToLine(item.line)}
                    className="min-w-0 flex-1 truncate text-left leading-5"
                    title={`${item.text} (L${item.line})`}
                  >
                    {item.text}
                  </button>
                  {!readOnly ? (
                    <span className="flex shrink-0 items-center gap-0.5 opacity-0 transition group-hover:opacity-100">
                      <button
                        type="button"
                        data-testid={`outline-promote-${idx}`}
                        disabled={item.level <= 1}
                        title={zh ? '升级标题（含子节）' : 'Promote section headings'}
                        aria-label={zh ? '升级标题' : 'Promote heading'}
                        onClick={(e) => {
                          e.stopPropagation()
                          onChangeContent(adjustSectionHeadingLevels(content, idx, -1))
                        }}
                        className="rounded p-0.5 text-ds-faint hover:bg-ds-hover hover:text-ds-ink disabled:opacity-30"
                      >
                        <ArrowLeftToLine className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        data-testid={`outline-demote-${idx}`}
                        disabled={item.level >= 4}
                        title={zh ? '降级标题（含子节）' : 'Demote section headings'}
                        aria-label={zh ? '降级标题' : 'Demote heading'}
                        onClick={(e) => {
                          e.stopPropagation()
                          onChangeContent(adjustSectionHeadingLevels(content, idx, 1))
                        }}
                        className="rounded p-0.5 text-ds-faint hover:bg-ds-hover hover:text-ds-ink disabled:opacity-30"
                      >
                        <ArrowRightToLine className="h-3 w-3" />
                      </button>
                    </span>
                  ) : null}
                </div>
              )
            })}
          </div>
        )}
      </nav>

      {/* Compact document metrics HUD */}
      <div
        data-testid="write-outline-metrics-hud"
        className="shrink-0 border-t border-ds-border-muted bg-ds-subtle/50 px-3 py-2 text-[11px] text-ds-muted"
      >
        <div className="flex items-center justify-between gap-2 font-medium text-ds-ink">
          <span>{zh ? `${metrics.wordCount.toLocaleString()} 字` : `${metrics.wordCount.toLocaleString()} words`}</span>
          <span className="inline-flex items-center gap-1 text-ds-faint" title={zh ? '预估审阅耗时' : 'Estimated review time'}>
            <Clock className="h-3 w-3" />
            {zh ? `约 ${metrics.estimatedReviewMinutes} 分钟` : `~${metrics.estimatedReviewMinutes} min`}
          </span>
        </div>
        <div className="mt-1 flex items-center gap-3 text-[10.5px] text-ds-faint">
          <span className="inline-flex items-center gap-1">
            <Table2 className="h-3 w-3" />
            {zh ? `${metrics.tableCount} 表` : `${metrics.tableCount} tables`}
          </span>
          <span className="inline-flex items-center gap-1">
            <Image className="h-3 w-3" />
            {zh ? `${metrics.figureCount} 图` : `${metrics.figureCount} figs`}
          </span>
        </div>
      </div>
    </aside>
  )
}
