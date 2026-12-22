import {
  RangeSetBuilder,
  StateEffect,
  StateField,
  type Extension
} from '@codemirror/state'
import {
  Decoration,
  EditorView,
  GutterMarker,
  gutter,
  type DecorationSet
} from '@codemirror/view'
import type { DocumentComment } from '@shared/write-document'

export type TrackedCommentAnchor = {
  commentId: string
  from: number
  to: number
  text: string
  severity: 'major' | 'minor' | 'suggestion'
  status: 'open' | 'resolved'
  reviewer?: string
  commentPreview: string
  prefixContext?: string
  suffixContext?: string
}

export const setWriteCommentsEffect = StateEffect.define<TrackedCommentAnchor[]>()
export const setActiveWriteCommentEffect = StateEffect.define<string | null>()

export type WriteCommentState = {
  anchors: TrackedCommentAnchor[]
  activeCommentId: string | null
}

function findClosestOccurrence(haystack: string, needle: string, target: number): number {
  if (!needle) return -1
  let best = -1
  let bestDist = Number.POSITIVE_INFINITY
  let cursor = 0
  while (cursor <= haystack.length) {
    const idx = haystack.indexOf(needle, cursor)
    if (idx < 0) break
    const dist = Math.abs(idx - target)
    if (dist < bestDist) {
      bestDist = dist
      best = idx
    }
    cursor = idx + Math.max(1, needle.length)
  }
  return best
}

/**
 * Relocate comment anchors against live document text so that inline highlights
 * and gutter pins remain accurate even after earlier edits shift offsets.
 */
export function resolveTrackedCommentAnchors(
  docText: string,
  comments: readonly DocumentComment[]
): TrackedCommentAnchor[] {
  const result: TrackedCommentAnchor[] = []
  for (const comment of comments) {
    const rawText = comment.anchor?.text ?? ''
    if (!rawText) continue
    let from = comment.anchor.from
    let to = comment.anchor.to
    const exactMatch =
      Number.isInteger(from) &&
      Number.isInteger(to) &&
      from >= 0 &&
      to > from &&
      to <= docText.length &&
      docText.slice(from, to) === rawText

    if (!exactMatch) {
      const targetOffset = Number.isFinite(from) ? Math.max(0, from) : 0
      const prefix = comment.prefixContext ?? ''
      const suffix = comment.suffixContext ?? ''
      let found = -1
      if (prefix || suffix) {
        const idx = findClosestOccurrence(docText, `${prefix}${rawText}${suffix}`, Math.max(0, targetOffset - prefix.length))
        if (idx >= 0) found = idx + prefix.length
      }
      if (found < 0) {
        found = findClosestOccurrence(docText, rawText, targetOffset)
      }
      if (found < 0) continue
      from = found
      to = found + rawText.length
    }

    result.push({
      commentId: comment.id,
      from,
      to,
      text: rawText,
      severity: comment.severity ?? 'minor',
      status: comment.status,
      reviewer: comment.reviewer,
      commentPreview: comment.text.slice(0, 120),
      prefixContext: comment.prefixContext,
      suffixContext: comment.suffixContext
    })
  }
  return result.sort((a, b) => a.from - b.from || a.to - b.to)
}

export const writeCommentStateField = StateField.define<WriteCommentState>({
  create: () => ({ anchors: [], activeCommentId: null }),
  update(value, tr) {
    let anchors = value.anchors
    let activeCommentId = value.activeCommentId

    if (tr.docChanged && anchors.length > 0) {
      const docLen = tr.state.doc.length
      anchors = anchors
        .map((item) => {
          const mappedFrom = tr.changes.mapPos(item.from, 1)
          const mappedTo = tr.changes.mapPos(item.to, -1)
          if (mappedTo > mappedFrom && mappedFrom >= 0 && mappedTo <= docLen) {
            return { ...item, from: mappedFrom, to: mappedTo }
          }
          // Try lightweight re-anchor if range collapsed
          const fallbackIdx = findClosestOccurrence(tr.state.doc.toString(), item.text, mappedFrom)
          if (fallbackIdx >= 0) {
            return { ...item, from: fallbackIdx, to: fallbackIdx + item.text.length }
          }
          return null
        })
        .filter((item): item is TrackedCommentAnchor => item !== null)
    }

    for (const effect of tr.effects) {
      if (effect.is(setWriteCommentsEffect)) {
        anchors = effect.value
      } else if (effect.is(setActiveWriteCommentEffect)) {
        activeCommentId = effect.value
      }
    }

    if (anchors === value.anchors && activeCommentId === value.activeCommentId) return value
    return { anchors, activeCommentId }
  },
  provide: (field) =>
    EditorView.decorations.from(field, (state): DecorationSet => {
      if (state.anchors.length === 0) return Decoration.none
      const builder = new RangeSetBuilder<Decoration>()
      const sorted = [...state.anchors].sort((a, b) => a.from - b.from || a.to - b.to)
      for (const anchor of sorted) {
        if (anchor.to <= anchor.from) continue
        const isActive = anchor.commentId === state.activeCommentId
        const cls = [
          'cm-write-comment-highlight',
          `cm-write-comment-severity-${anchor.severity}`,
          anchor.status === 'resolved' ? 'cm-write-comment-resolved' : 'cm-write-comment-open',
          isActive ? 'cm-write-comment-active' : ''
        ]
          .filter(Boolean)
          .join(' ')
        builder.add(
          anchor.from,
          anchor.to,
          Decoration.mark({
            class: cls,
            attributes: {
              'data-comment-id': anchor.commentId,
              title: `${anchor.reviewer ? `[${anchor.reviewer}] ` : ''}${anchor.commentPreview}`
            }
          })
        )
      }
      return builder.finish()
    })
})

class CommentPinGutterMarker extends GutterMarker {
  constructor(
    readonly commentIds: readonly string[],
    readonly severity: 'major' | 'minor' | 'suggestion',
    readonly hasOpen: boolean,
    readonly active: boolean,
    readonly tooltip: string,
    readonly onSelect: (commentId: string) => void
  ) {
    super()
  }

  override eq(other: CommentPinGutterMarker): boolean {
    return (
      other.severity === this.severity &&
      other.hasOpen === this.hasOpen &&
      other.active === this.active &&
      other.commentIds.length === this.commentIds.length &&
      other.commentIds.every((id, i) => id === this.commentIds[i])
    )
  }

  override toDOM(): HTMLElement {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = [
      'cm-write-comment-pin',
      `cm-write-comment-pin-${this.severity}`,
      this.hasOpen ? 'cm-write-comment-pin-open' : 'cm-write-comment-pin-resolved',
      this.active ? 'cm-write-comment-pin-active' : ''
    ]
      .filter(Boolean)
      .join(' ')
    button.dataset.commentId = this.commentIds[0] ?? ''
    button.dataset.commentCount = String(this.commentIds.length)
    button.title = this.tooltip
    button.setAttribute('aria-label', this.tooltip)
    button.textContent = this.commentIds.length > 1 ? String(this.commentIds.length) : '●'
    button.addEventListener('mousedown', (event) => {
      event.preventDefault()
      event.stopPropagation()
      const firstId = this.commentIds[0]
      if (firstId) this.onSelect(firstId)
    })
    return button
  }
}

const commentHighlightBaseTheme = EditorView.baseTheme({
  '.cm-write-comment-highlight': {
    borderRadius: '2px',
    cursor: 'pointer',
    transition: 'background-color 120ms ease'
  },
  '.cm-write-comment-open.cm-write-comment-severity-major': {
    backgroundColor: 'rgba(239, 68, 68, 0.16)',
    borderBottom: '2px solid rgba(220, 38, 38, 0.72)'
  },
  '.cm-write-comment-open.cm-write-comment-severity-minor': {
    backgroundColor: 'rgba(245, 158, 11, 0.18)',
    borderBottom: '2px solid rgba(217, 119, 6, 0.7)'
  },
  '.cm-write-comment-open.cm-write-comment-severity-suggestion': {
    backgroundColor: 'rgba(14, 165, 233, 0.15)',
    borderBottom: '2px solid rgba(2, 132, 199, 0.65)'
  },
  '.cm-write-comment-resolved': {
    backgroundColor: 'rgba(148, 163, 184, 0.14)',
    borderBottom: '1px dashed rgba(100, 116, 139, 0.45)'
  },
  '.cm-write-comment-active': {
    outline: '2px solid rgba(245, 158, 11, 0.85)',
    backgroundColor: 'rgba(245, 158, 11, 0.28)'
  },
  '.cm-write-comment-gutter': {
    width: '22px',
    minWidth: '22px',
    backgroundColor: 'transparent',
    borderRight: 'none'
  },
  '.cm-write-comment-gutter .cm-gutterElement': {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '0 2px'
  },
  '.cm-write-comment-pin': {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '16px',
    height: '16px',
    borderRadius: '9999px',
    border: 'none',
    fontSize: '10px',
    fontWeight: '700',
    lineHeight: '1',
    cursor: 'pointer',
    padding: '0'
  },
  '.cm-write-comment-pin-major.cm-write-comment-pin-open': {
    backgroundColor: '#ef4444',
    color: '#ffffff'
  },
  '.cm-write-comment-pin-minor.cm-write-comment-pin-open': {
    backgroundColor: '#f59e0b',
    color: '#ffffff'
  },
  '.cm-write-comment-pin-suggestion.cm-write-comment-pin-open': {
    backgroundColor: '#0ea5e9',
    color: '#ffffff'
  },
  '.cm-write-comment-pin-resolved': {
    backgroundColor: '#cbd5e1',
    color: '#475569'
  },
  '.cm-write-comment-pin-active': {
    boxShadow: '0 0 0 2px #0f172a'
  }
})

export function buildWriteCommentHighlightExtension(options: {
  onSelectComment: (commentId: string) => void
}): Extension {
  const commentGutter = gutter({
    class: 'cm-write-comment-gutter',
    lineMarker(view, line) {
      const state = view.state.field(writeCommentStateField, false)
      if (!state || state.anchors.length === 0) return null
      const matching = state.anchors.filter(
        (anchor) => anchor.from >= line.from && anchor.from <= line.to
      )
      if (matching.length === 0) return null
      const hasMajor = matching.some((c) => c.status === 'open' && c.severity === 'major')
      const hasMinor = matching.some((c) => c.status === 'open' && c.severity === 'minor')
      const severity = hasMajor ? 'major' : hasMinor ? 'minor' : matching[0]!.severity
      const hasOpen = matching.some((c) => c.status === 'open')
      const active = matching.some((c) => c.commentId === state.activeCommentId)
      const tooltip = matching
        .map((c) => `${c.reviewer ? `[${c.reviewer}] ` : ''}${c.commentPreview}`)
        .join('\n')
      return new CommentPinGutterMarker(
        matching.map((c) => c.commentId),
        severity,
        hasOpen,
        active,
        tooltip,
        options.onSelectComment
      )
    },
    lineMarkerChange(update) {
      return (
        update.docChanged ||
        update.startState.field(writeCommentStateField, false) !==
          update.state.field(writeCommentStateField, false)
      )
    }
  })

  const clickHandler = EditorView.domEventHandlers({
    click(event) {
      const target = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>('[data-comment-id]') : null
      const commentId = target?.dataset.commentId
      if (!commentId) return false
      options.onSelectComment(commentId)
      return false
    }
  })

  return [
    writeCommentStateField,
    commentGutter,
    clickHandler,
    commentHighlightBaseTheme
  ]
}
