import {
  EditorSelection,
  RangeSetBuilder,
  StateEffect,
  StateField,
  type Extension
} from '@codemirror/state'
import {
  Decoration,
  EditorView,
  WidgetType,
  type DecorationSet
} from '@codemirror/view'
import { diffWordsWithSpace } from 'diff'

export interface InlineDiffHunk {
  hunkId: string
  from: number
  to: number
  originalText: string
  proposedText: string
  status: 'pending' | 'accepted' | 'rejected'
  rationale?: string
  sourceRefs?: string[]
}

export type InlineDiffCallbacks = {
  onAcceptHunk?: (hunk: InlineDiffHunk) => void
  onRejectHunk?: (hunk: InlineDiffHunk) => void
  onRefineHunk?: (hunk: InlineDiffHunk) => void
}

export type InlineDiffState = {
  hunks: InlineDiffHunk[]
  activeHunkId: string | null
}

export const setInlineDiffHunksEffect = StateEffect.define<InlineDiffHunk[]>()
export const updateInlineDiffHunkStatusEffect = StateEffect.define<{
  hunkId: string
  status: InlineDiffHunk['status']
}>()
export const setActiveInlineDiffHunkEffect = StateEffect.define<string | null>()
export const clearInlineDiffEffect = StateEffect.define<null>()

/**
 * Compute granular word/clause-level InlineDiffHunks between originalText and proposedText,
 * shifted by `baseOffset` into the full document coordinate space.
 * Adjacent delete+insert pairs are merged into a single replacement hunk for clean UX.
 */
export function computeInlineDiffHunks(
  originalText: string,
  proposedText: string,
  options: {
    baseOffset?: number
    rationale?: string
    sourceRefs?: string[]
    idPrefix?: string
  } = {}
): InlineDiffHunk[] {
  const baseOffset = options.baseOffset ?? 0
  if (originalText === proposedText) return []

  const parts = diffWordsWithSpace(originalText, proposedText)
  const hunks: InlineDiffHunk[] = []
  let cursor = baseOffset
  let idx = 0
  let hunkSeq = 0

  while (idx < parts.length) {
    const part = parts[idx]!
    if (!part.added && !part.removed) {
      cursor += part.value.length
      idx += 1
      continue
    }

    let removedText = ''
    let addedText = ''
    const startOffset = cursor

    while (idx < parts.length && (parts[idx]!.added || parts[idx]!.removed)) {
      const current = parts[idx]!
      if (current.removed) {
        removedText += current.value
        cursor += current.value.length
      } else if (current.added) {
        addedText += current.value
      }
      idx += 1
    }

    hunkSeq += 1
    hunks.push({
      hunkId: `${options.idPrefix ?? 'hunk'}-${hunkSeq}`,
      from: startOffset,
      to: startOffset + removedText.length,
      originalText: removedText,
      proposedText: addedText,
      status: 'pending',
      ...(options.rationale ? { rationale: options.rationale } : {}),
      ...(options.sourceRefs?.length ? { sourceRefs: [...options.sourceRefs] } : {})
    })
  }

  return hunks
}

/**
 * Apply a single pending hunk onto an EditorView atomically.
 * Verifies the original slice still matches before replacing.
 */
export function acceptInlineDiffHunkInView(view: EditorView, hunkId: string): boolean {
  const state = view.state.field(inlineDiffStateField, false)
  if (!state) return false
  const hunk = state.hunks.find((h) => h.hunkId === hunkId && h.status === 'pending')
  if (!hunk) return false
  const docText = view.state.doc.toString()
  if (hunk.from < 0 || hunk.to > docText.length || docText.slice(hunk.from, hunk.to) !== hunk.originalText) {
    return false
  }
  view.dispatch({
    changes: { from: hunk.from, to: hunk.to, insert: hunk.proposedText },
    effects: updateInlineDiffHunkStatusEffect.of({ hunkId: hunk.hunkId, status: 'accepted' })
  })
  return true
}

/**
 * Reject a single pending hunk without modifying document text.
 */
export function rejectInlineDiffHunkInView(view: EditorView, hunkId: string): boolean {
  const state = view.state.field(inlineDiffStateField, false)
  if (!state) return false
  const hunk = state.hunks.find((h) => h.hunkId === hunkId && h.status === 'pending')
  if (!hunk) return false
  view.dispatch({
    effects: updateInlineDiffHunkStatusEffect.of({ hunkId: hunk.hunkId, status: 'rejected' })
  })
  return true
}

/**
 * Accept all remaining pending hunks in one atomic CodeMirror transaction (reverse offset order).
 */
export function acceptAllInlineDiffHunksInView(view: EditorView): boolean {
  const state = view.state.field(inlineDiffStateField, false)
  if (!state) return false
  const pending = state.hunks
    .filter((h) => h.status === 'pending')
    .sort((a, b) => a.from - b.from)
  if (pending.length === 0) return false
  const docText = view.state.doc.toString()
  for (const hunk of pending) {
    if (hunk.from < 0 || hunk.to > docText.length || docText.slice(hunk.from, hunk.to) !== hunk.originalText) {
      return false
    }
  }
  view.dispatch({
    changes: pending.map((hunk) => ({ from: hunk.from, to: hunk.to, insert: hunk.proposedText })),
    effects: clearInlineDiffEffect.of(null)
  })
  return true
}

/**
 * Reject all pending hunks and clear the inline diff layer.
 */
export function rejectAllInlineDiffHunksInView(view: EditorView): void {
  view.dispatch({ effects: clearInlineDiffEffect.of(null) })
}

/**
 * Scroll the editor to the previous or next pending hunk and focus it.
 */
export function navigateInlineDiffHunkInView(view: EditorView, direction: 'prev' | 'next'): InlineDiffHunk | null {
  const state = view.state.field(inlineDiffStateField, false)
  if (!state) return null
  const pending = state.hunks.filter((h) => h.status === 'pending')
  if (pending.length === 0) return null
  const currentIdx = pending.findIndex((h) => h.hunkId === state.activeHunkId)
  const nextIdx =
    currentIdx < 0
      ? 0
      : direction === 'next'
        ? (currentIdx + 1) % pending.length
        : (currentIdx - 1 + pending.length) % pending.length
  const target = pending[nextIdx]!
  view.dispatch({
    effects: setActiveInlineDiffHunkEffect.of(target.hunkId),
    selection: EditorSelection.cursor(Math.min(target.from, view.state.doc.length)),
    scrollIntoView: true
  })
  return target
}

class InlineDiffInsertionWidget extends WidgetType {
  constructor(
    readonly hunk: InlineDiffHunk,
    readonly active: boolean,
    readonly callbacks: InlineDiffCallbacks
  ) {
    super()
  }

  override eq(other: InlineDiffInsertionWidget): boolean {
    return (
      other.hunk.hunkId === this.hunk.hunkId &&
      other.hunk.proposedText === this.hunk.proposedText &&
      other.hunk.status === this.hunk.status &&
      other.active === this.active
    )
  }

  override toDOM(view: EditorView): HTMLElement {
    const container = document.createElement('span')
    container.className = `cm-inline-diff-widget${this.active ? ' cm-inline-diff-widget-active' : ''}`
    container.dataset.diffHunkId = this.hunk.hunkId

    if (this.hunk.proposedText) {
      const ins = document.createElement('span')
      ins.className = 'cm-inline-diff-ins'
      ins.textContent = this.hunk.proposedText
      container.appendChild(ins)
    }

    const actions = document.createElement('span')
    actions.className = 'cm-inline-diff-actions'
    actions.setAttribute('role', 'group')
    actions.setAttribute('aria-label', '修订操作')

    const makeBtn = (label: string, variant: string, testId: string, onClick: () => void): HTMLButtonElement => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = `cm-inline-diff-btn cm-inline-diff-btn-${variant}`
      btn.dataset.testid = testId
      btn.textContent = label
      btn.addEventListener('mousedown', (event) => {
        event.preventDefault()
        event.stopPropagation()
      })
      btn.addEventListener('click', (event) => {
        event.preventDefault()
        event.stopPropagation()
        onClick()
      })
      return btn
    }

    actions.appendChild(
      makeBtn('接受', 'accept', `inline-diff-accept-${this.hunk.hunkId}`, () => {
        if (this.callbacks.onAcceptHunk) {
          this.callbacks.onAcceptHunk(this.hunk)
        } else {
          acceptInlineDiffHunkInView(view, this.hunk.hunkId)
        }
      })
    )
    actions.appendChild(
      makeBtn('拒绝', 'reject', `inline-diff-reject-${this.hunk.hunkId}`, () => {
        if (this.callbacks.onRejectHunk) {
          this.callbacks.onRejectHunk(this.hunk)
        } else {
          rejectInlineDiffHunkInView(view, this.hunk.hunkId)
        }
      })
    )
    if (this.callbacks.onRefineHunk) {
      actions.appendChild(
        makeBtn('继续微调', 'refine', `inline-diff-refine-${this.hunk.hunkId}`, () => {
          this.callbacks.onRefineHunk?.(this.hunk)
        })
      )
    }

    container.appendChild(actions)
    return container
  }

  override ignoreEvent(): boolean {
    return true
  }
}

export const inlineDiffStateField = StateField.define<InlineDiffState>({
  create: () => ({ hunks: [], activeHunkId: null }),
  update(value, tr) {
    let hunks = value.hunks
    let activeHunkId = value.activeHunkId

    if (tr.docChanged && hunks.length > 0) {
      hunks = hunks.map((hunk) => {
        if (hunk.status !== 'pending') return hunk
        const mappedFrom = tr.changes.mapPos(hunk.from, 1)
        const mappedTo = tr.changes.mapPos(hunk.to, -1)
        return {
          ...hunk,
          from: Math.min(mappedFrom, tr.state.doc.length),
          to: Math.max(mappedFrom, Math.min(mappedTo, tr.state.doc.length))
        }
      })
    }

    for (const effect of tr.effects) {
      if (effect.is(setInlineDiffHunksEffect)) {
        hunks = effect.value
        activeHunkId = effect.value.find((h) => h.status === 'pending')?.hunkId ?? null
      } else if (effect.is(updateInlineDiffHunkStatusEffect)) {
        hunks = hunks.map((h) =>
          h.hunkId === effect.value.hunkId ? { ...h, status: effect.value.status } : h
        )
        const remaining = hunks.filter((h) => h.status === 'pending')
        if (!remaining.some((h) => h.hunkId === activeHunkId)) {
          activeHunkId = remaining[0]?.hunkId ?? null
        }
      } else if (effect.is(setActiveInlineDiffHunkEffect)) {
        activeHunkId = effect.value
      } else if (effect.is(clearInlineDiffEffect)) {
        hunks = []
        activeHunkId = null
      }
    }

    if (hunks === value.hunks && activeHunkId === value.activeHunkId) return value
    return { hunks, activeHunkId }
  }
})

const inlineDiffBaseTheme = EditorView.baseTheme({
  '.cm-inline-diff-del': {
    backgroundColor: 'rgba(239, 68, 68, 0.16)',
    color: '#b91c1c',
    textDecoration: 'line-through',
    borderRadius: '2px',
    padding: '0 1px'
  },
  '[data-theme="dark"] & .cm-inline-diff-del': {
    backgroundColor: 'rgba(239, 68, 68, 0.25)',
    color: '#fca5a5'
  },
  '.cm-inline-diff-del-active': {
    outline: '1.5px solid rgba(239, 68, 68, 0.7)'
  },
  '.cm-inline-diff-widget': {
    display: 'inline',
    verticalAlign: 'baseline'
  },
  '.cm-inline-diff-ins': {
    backgroundColor: 'rgba(16, 185, 129, 0.18)',
    color: '#047857',
    borderRadius: '3px',
    padding: '0 2px',
    borderBottom: '1.5px solid rgba(16, 185, 129, 0.7)',
    whiteSpace: 'pre-wrap'
  },
  '[data-theme="dark"] & .cm-inline-diff-ins': {
    backgroundColor: 'rgba(16, 185, 129, 0.24)',
    color: '#6ee7b7'
  },
  '.cm-inline-diff-actions': {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '3px',
    marginLeft: '5px',
    padding: '1px 4px',
    borderRadius: '6px',
    backgroundColor: 'var(--ds-card, #ffffff)',
    border: '1px solid var(--ds-border, #cbd5e1)',
    boxShadow: '0 2px 6px rgba(15, 23, 42, 0.1)',
    verticalAlign: 'middle',
    userSelect: 'none'
  },
  '.cm-inline-diff-btn': {
    border: 'none',
    borderRadius: '4px',
    padding: '1px 6px',
    fontSize: '11px',
    fontWeight: '600',
    lineHeight: '1.4',
    cursor: 'pointer'
  },
  '.cm-inline-diff-btn-accept': {
    backgroundColor: '#10b981',
    color: '#ffffff'
  },
  '.cm-inline-diff-btn-reject': {
    backgroundColor: '#f1f5f9',
    color: '#475569'
  },
  '.cm-inline-diff-btn-refine': {
    backgroundColor: 'rgba(59, 130, 246, 0.14)',
    color: '#1d4ed8'
  }
})

export function buildInlineDiffExtension(callbacks: InlineDiffCallbacks = {}): Extension {
  const decorationsProvider = EditorView.decorations.compute([inlineDiffStateField], (state): DecorationSet => {
    const diffState = state.field(inlineDiffStateField)
    const pending = diffState.hunks
      .filter((h) => h.status === 'pending')
      .sort((a, b) => a.from - b.from || a.to - b.to)
    if (pending.length === 0) return Decoration.none

    const builder = new RangeSetBuilder<Decoration>()
    const docLen = state.doc.length
    for (const hunk of pending) {
      const from = Math.max(0, Math.min(docLen, hunk.from))
      const to = Math.max(from, Math.min(docLen, hunk.to))
      const isActive = hunk.hunkId === diffState.activeHunkId
      if (to > from) {
        builder.add(
          from,
          to,
          Decoration.mark({
            class: isActive ? 'cm-inline-diff-del cm-inline-diff-del-active' : 'cm-inline-diff-del',
            attributes: { 'data-diff-hunk-id': hunk.hunkId }
          })
        )
      }
      builder.add(
        to,
        to,
        Decoration.widget({
          widget: new InlineDiffInsertionWidget(hunk, isActive, callbacks),
          side: 1
        })
      )
    }
    return builder.finish()
  })

  return [
    inlineDiffStateField,
    decorationsProvider,
    inlineDiffBaseTheme
  ]
}
