import { useCallback, useEffect, useRef, useState, type MutableRefObject, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Annotation, Compartment, EditorSelection, EditorState, RangeSetBuilder, StateEffect, StateField, type Extension } from '@codemirror/state'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { bracketMatching, indentOnInput } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { Decoration, type DecorationSet, drawSelection, EditorView, highlightActiveLine, keymap, type ViewUpdate } from '@codemirror/view'
import { ChevronDown, ChevronUp, Replace, X } from 'lucide-react'
import type { DocumentComment } from '@shared/write-document'
import { buildInlineCompletionExtension, buildInlineCompletionPayload } from '../../write/inline-completion'
import { writeMarkdownLivePreviewExtensions, writeMarkdownSourceExtensions } from '../../write/markdown-live-preview'
import { createWriteRecentEdit, type WriteRecentEdit } from '../../write/recent-edits'
import { sddRequirementBadgeExtension } from '../../write/sdd-requirement-plugin'
import {
  filterWriteSlashCommands,
  resolveWorkspaceEngineeringSlashCommand,
  type WriteSlashCommandItem
} from '../../write/slash-commands'
import {
  buildWriteCommentHighlightExtension,
  resolveTrackedCommentAnchors,
  setActiveWriteCommentEffect,
  setWriteCommentsEffect
} from '../../write/comment-highlight-plugin'
import {
  buildInlineDiffExtension,
  clearInlineDiffEffect,
  navigateInlineDiffHunkInView,
  setInlineDiffHunksEffect,
  type InlineDiffHunk
} from '../../write/inline-diff-plugin'
import {
  buildCitationPillExtension,
  setCitationSourcesEffect,
  setStandardAuditEffect,
  type CitationMatch,
  type CitationSourceMeta,
  type StandardCitationAuditMeta
} from '../../write/citation-pill-plugin'
import { buildWriteTemplateShortcutExpansion } from '../../write/template-shortcuts'
import {
  buildWriteCanonicalTermPropagationChanges,
  buildWriteTermPropagationChanges,
  type WriteTermReplacementSeed
} from '../../write/term-propagation'
import { writeSelectionStatesEqual } from '../../write/write-selection'

export type WriteEditorHandle = {
  getProjectionText: () => string
  applyProjectedReplacement: (range: { from: number; to: number }, expected: string, replacement: string) => boolean
  insertAtCursor?: (text: string) => boolean
  navigateDiffHunk?: (direction: 'prev' | 'next') => void
  scrollToOffset?: (offset: number) => void
}

export type WriteRichEditorHandle = WriteEditorHandle

export type WriteSelectionAnchorRect = {
  left: number
  right: number
  top: number
  bottom: number
  width: number
  height: number
}

export type WriteSelectionRange = {
  from: number
  to: number
  startLine: number
  startColumn: number
  endLine: number
  endColumn: number
  text: string
  charCount: number
}

export type WriteEditorSelectionState = {
  text: string
  ranges: WriteSelectionRange[]
  charCount: number
  anchorRect?: WriteSelectionAnchorRect
}

type Props = {
  value: string
  workspaceRoot?: string | null
  filePath?: string | null
  imageDirectory?: string | null
  appearance?: 'source' | 'live'
  livePreviewEnabled?: boolean
  readOnly?: boolean
  completionModel: string
  completionEnabled: boolean
  completionDebounceMs: number
  completionMinAcceptScore: number
  completionLongEnabled: boolean
  completionLongDebounceMs: number
  completionLongMinAcceptScore: number
  recentEdits?: WriteRecentEdit[]
  onChange: (value: string) => void
  onDocumentEdit?: (edits: WriteRecentEdit[]) => void
  onSelectionChange: (selection: WriteEditorSelectionState) => void
  onSaveShortcut: () => void
  onImagePasteSaved?: () => void
  onImagePasteError?: (message: string) => void
  requirementBadges?: boolean
  scrollToLine?: { line: number; token: number } | null
  handleRef?: MutableRefObject<WriteRichEditorHandle | null>
  /** Review comments to highlight inline with clickable gutter pins. */
  comments?: DocumentComment[]
  activeCommentId?: string | null
  onSelectComment?: (commentId: string) => void
  /** Non-blocking inline word-level Track Changes hunks. */
  inlineDiffHunks?: InlineDiffHunk[]
  onAcceptDiffHunk?: (hunk: InlineDiffHunk) => void
  onRejectDiffHunk?: (hunk: InlineDiffHunk) => void
  onRefineDiffHunk?: (hunk: InlineDiffHunk) => void
  /** Citation provenance freshness metadata and click jump callback. */
  citationSources?: Record<string, CitationSourceMeta>
  standardAudits?: Record<string, StandardCitationAuditMeta>
  onCitationClick?: (citation: CitationMatch, sourceMeta?: CitationSourceMeta, anchorRect?: DOMRect) => void
  /** Active cursor line number reported for scroll-synced Outline Rail. */
  onActiveLineChange?: (line: number) => void
}

const externalValueSyncAnnotation = Annotation.define<boolean>()
const termPropagationAnnotation = Annotation.define<boolean>()
const RECENT_EDIT_CONTEXT_CHARS = 160

type FindHighlightPayload = { matches: Array<{ from: number; to: number }>; activeIndex: number }
const setFindHighlightsEffect = StateEffect.define<FindHighlightPayload>()
const findMatchDeco = Decoration.mark({ class: 'cm-write-find-match' })
const findActiveMatchDeco = Decoration.mark({ class: 'cm-write-find-match-active' })
const findHighlightField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decorations, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setFindHighlightsEffect)) {
        const builder = new RangeSetBuilder<Decoration>()
        effect.value.matches.forEach((m, index) => {
          if (m.to > m.from) {
            builder.add(m.from, m.to, index === effect.value.activeIndex ? findActiveMatchDeco : findMatchDeco)
          }
        })
        return builder.finish()
      }
    }
    return transaction.docChanged ? decorations.map(transaction.changes) : decorations
  },
  provide: (field) => EditorView.decorations.from(field)
})

function computeFindMatches(
  doc: string,
  query: string,
  caseSensitive: boolean,
  options?: { regex?: boolean; wholeWord?: boolean }
): Array<{ from: number; to: number }> {
  if (!query) return []
  const matches: Array<{ from: number; to: number }> = []
  if (options?.regex || options?.wholeWord) {
    try {
      const source = options.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const pattern = options.wholeWord ? `\\b(?:${source})\\b` : source
      const re = new RegExp(pattern, caseSensitive ? 'gu' : 'giu')
      let match: RegExpExecArray | null
      while ((match = re.exec(doc)) !== null && matches.length < 5000) {
        if (match[0].length === 0) {
          re.lastIndex += 1
          continue
        }
        matches.push({ from: match.index, to: match.index + match[0].length })
      }
      return matches
    } catch {
      return []
    }
  }
  const hay = caseSensitive ? doc : doc.toLowerCase()
  const needle = caseSensitive ? query : query.toLowerCase()
  let cursor = 0
  while (cursor <= hay.length - needle.length && matches.length < 5000) {
    const idx = hay.indexOf(needle, cursor)
    if (idx < 0) break
    matches.push({ from: idx, to: idx + needle.length })
    cursor = idx + Math.max(1, needle.length)
  }
  return matches
}

type SlashTriggerState = {
  from: number
  to: number
  query: string
  left: number
  top: number
}

function clampOffset(state: EditorState, offset = 0): number {
  const size = state.doc.length
  const value = Number(offset)
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(size, Math.floor(value)))
}

function positionForOffset(state: EditorState, offset: number): { line: number; column: number } {
  const point = clampOffset(state, offset)
  const line = state.doc.lineAt(point)
  return {
    line: line.number,
    column: point - line.from + 1
  }
}

function unionRects(rects: Array<{ left: number; right: number; top: number; bottom: number }>): WriteSelectionAnchorRect | undefined {
  if (rects.length === 0) return undefined
  let left = Number.POSITIVE_INFINITY
  let right = Number.NEGATIVE_INFINITY
  let top = Number.POSITIVE_INFINITY
  let bottom = Number.NEGATIVE_INFINITY
  for (const rect of rects) {
    left = Math.min(left, rect.left)
    right = Math.max(right, rect.right)
    top = Math.min(top, rect.top)
    bottom = Math.max(bottom, rect.bottom)
  }
  if (!Number.isFinite(left) || !Number.isFinite(right) || !Number.isFinite(top) || !Number.isFinite(bottom)) {
    return undefined
  }
  return {
    left,
    right,
    top,
    bottom,
    width: right - left,
    height: bottom - top
  }
}

function selectionAnchorRect(view: EditorView, ranges: WriteSelectionRange[]): WriteSelectionAnchorRect | undefined {
  const rects: Array<{ left: number; right: number; top: number; bottom: number }> = []
  for (const range of ranges) {
    const start = view.coordsAtPos(range.from, 1)
    const end = view.coordsAtPos(range.to, -1) ?? view.coordsAtPos(Math.max(range.from, range.to - 1), 1)
    if (start) rects.push(start)
    if (end) rects.push(end)
  }
  return unionRects(rects)
}

function selectionState(view: EditorView): WriteEditorSelectionState {
  const ranges = view.state.selection.ranges
    .map((range): WriteSelectionRange | null => {
      if (range.empty) return null
      const from = clampOffset(view.state, range.from)
      const to = clampOffset(view.state, range.to)
      const start = positionForOffset(view.state, from)
      const end = positionForOffset(view.state, Math.max(from, to - 1))
      const text = view.state.sliceDoc(from, to)
      return {
        from,
        to,
        startLine: start.line,
        startColumn: start.column,
        endLine: end.line,
        endColumn: end.column,
        text,
        charCount: Math.max(0, to - from)
      }
    })
    .filter((value): value is WriteSelectionRange => value !== null)

  const text = ranges.map((range) => range.text).join('\n\n')
  return {
    text,
    ranges,
    charCount: ranges.reduce((total, range) => total + range.charCount, 0),
    anchorRect: selectionAnchorRect(view, ranges)
  }
}

function recentEditsFromUpdate(update: ViewUpdate, filePath: string): WriteRecentEdit[] {
  const path = filePath.trim()
  if (!path || !update.docChanged) return []
  const edits: WriteRecentEdit[] = []
  const timestamp = Date.now()

  update.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
    const edit = createWriteRecentEdit({
      source: 'user',
      timestamp,
      filePath: path,
      from: fromA,
      to: toA,
      deletedText: update.startState.sliceDoc(fromA, toA),
      insertedText: inserted.toString(),
      beforeContext: update.startState.sliceDoc(Math.max(0, fromA - RECENT_EDIT_CONTEXT_CHARS), fromA),
      afterContext: update.state.sliceDoc(toB, Math.min(update.state.doc.length, toB + RECENT_EDIT_CONTEXT_CHARS))
    })
    if (edit) edits.push(edit)
  })

  return edits
}

function termReplacementSeedFromUpdate(update: ViewUpdate): WriteTermReplacementSeed | null {
  const changes: WriteTermReplacementSeed[] = []
  update.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
    changes.push({
      from: fromB,
      to: toB,
      deletedText: update.startState.sliceDoc(fromA, toA),
      insertedText: inserted.toString()
    })
  })
  if (changes.length !== 1) return null
  const [change] = changes
  if (!change.deletedText || !change.insertedText) return null
  return change
}

function buildEditorTheme(appearance: 'source' | 'live'): Extension {
  const sourceMode = appearance === 'source'
  return EditorView.theme({
    '&': {
      height: '100%',
      minWidth: '0',
      minHeight: '0',
      color: 'var(--ds-text)',
      backgroundColor: 'transparent',
      fontFamily: sourceMode
        ? 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace'
        : "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Microsoft YaHei', sans-serif",
      fontSize: sourceMode ? '13.5px' : '15px'
    },
    '.cm-scroller': {
      overflow: 'auto',
      lineHeight: '1.78',
      backgroundColor: 'transparent'
    },
    '.cm-content': {
      minHeight: '100%',
      padding: sourceMode ? '24px 24px 56px' : 'clamp(32px, 5.5vh, 56px) 24px 120px',
      caretColor: 'var(--ds-text)'
    },
    '.cm-cursor, .cm-dropCursor': {
      borderLeftColor: 'var(--ds-text)'
    },
    '.cm-selectionBackground': {
      backgroundColor: 'var(--write-selection-bg, var(--ds-selection))'
    },
    '.cm-content::selection, .cm-content *::selection': {
      backgroundColor: 'var(--write-selection-bg, var(--ds-selection))',
      color: 'var(--write-selection-text, inherit)'
    },
    '.cm-gutters': {
      backgroundColor: 'transparent',
      borderRight: 'none'
    },
    '.cm-activeLine': {
      backgroundColor: 'rgba(0, 0, 0, 0.025)'
    },
    '[data-theme="dark"] & .cm-activeLine': {
      backgroundColor: 'rgba(255, 255, 255, 0.04)'
    }
  })
}

function buildInteractionExtensions(readOnly: boolean, appearance: 'source' | 'live'): Extension[] {
  return [
    EditorState.readOnly.of(readOnly),
    EditorView.editable.of(!readOnly),
    EditorView.contentAttributes.of({
      'aria-label': readOnly ? '只读文档正文' : '文档正文编辑器',
      spellcheck: readOnly ? 'false' : 'true',
      autocorrect: readOnly ? 'off' : 'on',
      autocapitalize: readOnly ? 'off' : 'sentences',
      'data-write-editor-mode': appearance
    })
  ]
}

function hasClipboardImage(event: ClipboardEvent): boolean {
  const items = event.clipboardData?.items
  if (!items) return false
  return Array.from(items).some((item) => item.kind === 'file' && item.type.startsWith('image/'))
}

function buildPastedImageMarkdown(
  state: EditorState,
  from: number,
  to: number,
  markdownPath: string
): { text: string; cursor: number } {
  const before = from > 0 ? state.sliceDoc(from - 1, from) : ''
  const after = to < state.doc.length ? state.sliceDoc(to, to + 1) : ''
  const leadingBreak = from > 0 && before !== '\n' ? '\n' : ''
  const trailingBreak = after && after !== '\n' ? '\n' : ''
  const text = `${leadingBreak}![Pasted image](${markdownPath})${trailingBreak}\n`
  return {
    text,
    cursor: from + text.length
  }
}

function expandWriteTemplateShortcut(view: EditorView): boolean {
  const selection = view.state.selection.main
  if (!selection.empty) return false
  const expansion = buildWriteTemplateShortcutExpansion({
    text: view.state.doc.toString(),
    cursor: selection.head
  })
  if (!expansion) return false

  const nextHead = expansion.from + expansion.insert.length
  view.dispatch({
    changes: {
      from: expansion.from,
      to: expansion.to,
      insert: expansion.insert
    },
    selection: EditorSelection.cursor(nextHead),
    scrollIntoView: true
  })
  return true
}

export function WriteMarkdownEditor({
  value,
  workspaceRoot,
  filePath,
  imageDirectory,
  appearance = 'live',
  livePreviewEnabled = appearance === 'live',
  readOnly = false,
  completionModel,
  completionEnabled,
  completionDebounceMs,
  completionMinAcceptScore,
  completionLongEnabled,
  completionLongDebounceMs,
  completionLongMinAcceptScore,
  recentEdits = [],
  onChange,
  onDocumentEdit,
  onSelectionChange,
  onSaveShortcut,
  onImagePasteSaved,
  onImagePasteError,
  requirementBadges = false,
  scrollToLine = null,
  handleRef,
  comments = [],
  activeCommentId = null,
  onSelectComment,
  inlineDiffHunks = [],
  onAcceptDiffHunk,
  onRejectDiffHunk,
  onRefineDiffHunk,
  citationSources = {},
  standardAudits = {},
  onCitationClick,
  onActiveLineChange
}: Props): ReactElement {
  const { i18n } = useTranslation('common')
  const isZh = i18n.language.startsWith('zh')
  const [findOpen, setFindOpen] = useState(false)
  const [replaceOpen, setReplaceOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [replaceText, setReplaceText] = useState('')
  const [findCaseSensitive, setFindCaseSensitive] = useState(false)
  const [findRegex, setFindRegex] = useState(false)
  const [findWholeWord, setFindWholeWord] = useState(false)
  const [findMatches, setFindMatches] = useState<Array<{ from: number; to: number }>>([])
  const [findActiveIndex, setFindActiveIndex] = useState(0)
  const findInputRef = useRef<HTMLInputElement | null>(null)
  const [slashState, setSlashState] = useState<SlashTriggerState | null>(null)
  const [slashSelectedIndex, setSlashSelectedIndex] = useState(0)
  const slashStateRef = useRef<SlashTriggerState | null>(null)
  const slashSelectedIndexRef = useRef(0)
  const openFindBarRef = useRef<(withReplace: boolean, view: EditorView) => void>(() => {})
  const updateSlashTriggerRef = useRef<(view: EditorView) => void>(() => {})
  const hostRef = useRef<HTMLDivElement | null>(null)
  const viewRef = useRef<EditorView | null>(null)
  const themeCompartmentRef = useRef<Compartment | null>(null)
  const livePreviewCompartmentRef = useRef<Compartment | null>(null)
  const editableCompartmentRef = useRef<Compartment | null>(null)
  const workspaceRootRef = useRef(workspaceRoot ?? '')
  const filePathRef = useRef(filePath ?? '')
  const imageDirectoryRef = useRef(imageDirectory ?? '')
  const livePreviewEnabledRef = useRef(livePreviewEnabled)
  const readOnlyRef = useRef(readOnly)
  const completionModelRef = useRef(completionModel)
  const completionEnabledRef = useRef(completionEnabled)
  const completionDebounceMsRef = useRef(completionDebounceMs)
  const completionMinAcceptScoreRef = useRef(completionMinAcceptScore)
  const completionLongEnabledRef = useRef(completionLongEnabled)
  const completionLongDebounceMsRef = useRef(completionLongDebounceMs)
  const completionLongMinAcceptScoreRef = useRef(completionLongMinAcceptScore)
  const recentEditsRef = useRef(recentEdits)
  const appearanceRef = useRef(appearance)
  const onChangeRef = useRef(onChange)
  const onDocumentEditRef = useRef(onDocumentEdit)
  const onSelectionChangeRef = useRef(onSelectionChange)
  const onSaveShortcutRef = useRef(onSaveShortcut)
  const onImagePasteSavedRef = useRef(onImagePasteSaved)
  const onImagePasteErrorRef = useRef(onImagePasteError)
  const onSelectCommentRef = useRef(onSelectComment)
  const onAcceptDiffHunkRef = useRef(onAcceptDiffHunk)
  const onRejectDiffHunkRef = useRef(onRejectDiffHunk)
  const onRefineDiffHunkRef = useRef(onRefineDiffHunk)
  const onCitationClickRef = useRef(onCitationClick)
  const onActiveLineChangeRef = useRef(onActiveLineChange)
  const lastReportedLineRef = useRef<number>(1)
  const valueRef = useRef(value)
  const lastSelectionRef = useRef<WriteEditorSelectionState | null>(null)
  const lastEmittedValueRef = useRef<string | null>(null)

  workspaceRootRef.current = workspaceRoot ?? ''
  filePathRef.current = filePath ?? ''
  imageDirectoryRef.current = imageDirectory ?? ''
  livePreviewEnabledRef.current = livePreviewEnabled
  readOnlyRef.current = readOnly
  completionModelRef.current = completionModel
  completionEnabledRef.current = completionEnabled
  completionDebounceMsRef.current = completionDebounceMs
  completionMinAcceptScoreRef.current = completionMinAcceptScore
  completionLongEnabledRef.current = completionLongEnabled
  completionLongDebounceMsRef.current = completionLongDebounceMs
  completionLongMinAcceptScoreRef.current = completionLongMinAcceptScore
  recentEditsRef.current = recentEdits
  appearanceRef.current = appearance
  onChangeRef.current = onChange
  onDocumentEditRef.current = onDocumentEdit
  onSelectionChangeRef.current = onSelectionChange
  onSaveShortcutRef.current = onSaveShortcut
  onImagePasteSavedRef.current = onImagePasteSaved
  onImagePasteErrorRef.current = onImagePasteError
  onSelectCommentRef.current = onSelectComment
  onAcceptDiffHunkRef.current = onAcceptDiffHunk
  onRejectDiffHunkRef.current = onRejectDiffHunk
  onRefineDiffHunkRef.current = onRefineDiffHunk
  onCitationClickRef.current = onCitationClick
  onActiveLineChangeRef.current = onActiveLineChange
  valueRef.current = value

  useEffect(() => {
    if (!hostRef.current) return

    const inlineCompletionCompartment = new Compartment()
    const themeCompartment = new Compartment()
    const livePreviewCompartment = new Compartment()
    const editableCompartment = new Compartment()
    themeCompartmentRef.current = themeCompartment
    livePreviewCompartmentRef.current = livePreviewCompartment
    editableCompartmentRef.current = editableCompartment
    const inlineCompletionExtension = buildInlineCompletionExtension({
      getDebounceMs: () => completionDebounceMsRef.current,
      getMinAcceptScore: () => completionMinAcceptScoreRef.current,
      getLongDebounceMs: () => completionLongDebounceMsRef.current,
      getLongMinAcceptScore: () => completionLongMinAcceptScoreRef.current,
      isLongEnabled: () => completionLongEnabledRef.current,
      isEnabled: () => completionEnabledRef.current && !readOnlyRef.current,
      getFilePath: () => filePathRef.current,
      language: 'markdown',
      getModel: () => completionModelRef.current,
      requestCompletion: async (context, mode, signal) => {
        if (typeof window.workwise?.requestWriteInlineCompletion !== 'function') return null
        if (signal?.aborted) return null
        const requestId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `ic-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
        const onAbort = (): void => {
          void window.workwise?.cancelWriteInlineCompletion?.({ requestId })?.catch(() => undefined)
        }
        signal?.addEventListener('abort', onAbort, { once: true })
        try {
          const result = await window.workwise.requestWriteInlineCompletion({
            requestId,
            ...buildInlineCompletionPayload(context, {
              model: completionModelRef.current,
              workspaceRoot: workspaceRootRef.current,
              mode,
              recentEdits: recentEditsRef.current
            })
          })
          if (signal?.aborted || !result.ok) return null
          if (result.action?.kind === 'edit') {
            return {
              text: result.action.replacement,
              action: result.action,
              mode
            }
          }
          const completionText = result.action ? result.action.text : result.completion
          if (!completionText) return null
          return {
            text: completionText,
            action: result.action,
            mode
          }
        } finally {
          signal?.removeEventListener('abort', onAbort)
        }
      }
    })

    const state = EditorState.create({
      doc: valueRef.current,
      extensions: [
        themeCompartment.of(buildEditorTheme(appearanceRef.current)),
        livePreviewCompartment.of(
          appearanceRef.current === 'live' && livePreviewEnabledRef.current
            ? writeMarkdownLivePreviewExtensions(filePathRef.current, workspaceRootRef.current)
            : writeMarkdownSourceExtensions()
        ),
        findHighlightField,
        buildWriteCommentHighlightExtension({
          onSelectComment: (commentId) => onSelectCommentRef.current?.(commentId)
        }),
        buildInlineDiffExtension({
          onAcceptHunk: (hunk) => onAcceptDiffHunkRef.current?.(hunk),
          onRejectHunk: (hunk) => onRejectDiffHunkRef.current?.(hunk),
          onRefineHunk: (hunk) => onRefineDiffHunkRef.current?.(hunk)
        }),
        buildCitationPillExtension({
          onCitationClick: (citation, meta, rect) => onCitationClickRef.current?.(citation, meta, rect)
        }),
        ...(requirementBadges ? [sddRequirementBadgeExtension()] : []),
        editableCompartment.of(buildInteractionExtensions(readOnlyRef.current, appearanceRef.current)),
        markdown({ base: markdownLanguage, codeLanguages: languages }),
        history(),
        drawSelection(),
        highlightActiveLine(),
        indentOnInput(),
        bracketMatching(),
        EditorView.lineWrapping,
        keymap.of([
          ...defaultKeymap,
          ...historyKeymap,
          {
            key: 'Tab',
            run: (view) => {
              if (readOnlyRef.current) return false
              return expandWriteTemplateShortcut(view)
            }
          },
          indentWithTab,
          {
            key: 'Mod-s',
            run: () => {
              onSaveShortcutRef.current()
              return true
            }
          },
          {
            key: 'Mod-f',
            run: (view) => {
              openFindBarRef.current(false, view)
              return true
            }
          },
          {
            key: 'Mod-h',
            run: (view) => {
              openFindBarRef.current(!readOnlyRef.current, view)
              return true
            }
          }
        ]),
        EditorView.domEventHandlers({
          paste(event, view) {
            if (readOnlyRef.current) return false
            if (!hasClipboardImage(event)) return false
            const nextWorkspaceRoot = workspaceRootRef.current.trim()
            const nextFilePath = filePathRef.current.trim()
            if (!nextWorkspaceRoot || !nextFilePath) {
              onImagePasteErrorRef.current?.('Open a workspace file before pasting an image.')
              event.preventDefault()
              return true
            }
            if (typeof window.workwise?.saveWorkspaceClipboardImage !== 'function') return false

            event.preventDefault()
            void window.workwise
              .saveWorkspaceClipboardImage({
                workspaceRoot: nextWorkspaceRoot,
                currentFilePath: nextFilePath,
                ...(imageDirectoryRef.current.trim()
                  ? { imageDirectory: imageDirectoryRef.current.trim() }
                  : {})
              })
              .then((result) => {
                if (!result.ok) {
                  onImagePasteErrorRef.current?.(result.message)
                  return
                }
                if (!viewRef.current || viewRef.current !== view || filePathRef.current.trim() !== nextFilePath) {
                  return
                }
                const selection = view.state.selection.main
                const insertion = buildPastedImageMarkdown(
                  view.state,
                  selection.from,
                  selection.to,
                  result.markdownPath
                )
                view.focus()
                view.dispatch({
                  changes: {
                    from: selection.from,
                    to: selection.to,
                    insert: insertion.text
                  },
                  selection: EditorSelection.cursor(insertion.cursor),
                  scrollIntoView: true
                })
                onImagePasteSavedRef.current?.()
              })
              .catch((error) => {
                onImagePasteErrorRef.current?.(
                  error instanceof Error ? error.message : String(error)
                )
              })
            return true
          }
        }),
        inlineCompletionCompartment.of(inlineCompletionExtension),
        EditorView.updateListener.of((update) => {
          const externalValueSync = update.transactions.some((transaction) =>
            transaction.annotation(externalValueSyncAnnotation)
          )
          const termPropagationSync = update.transactions.some((transaction) =>
            transaction.annotation(termPropagationAnnotation)
          )
          // Materialise the document string at most once per update; on large
          // documents doc.toString() walks the whole rope and used to run for
          // both the onChange emit and the term propagation scan.
          let docString: string | null = null
          const docText = (): string => {
            if (docString === null) docString = update.state.doc.toString()
            return docString
          }
          if (update.docChanged && !externalValueSync) {
            const recentEdits = recentEditsFromUpdate(update, filePathRef.current)
            if (recentEdits.length > 0) onDocumentEditRef.current?.(recentEdits)
            lastEmittedValueRef.current = docText()
            onChangeRef.current(lastEmittedValueRef.current)
          }
          if (update.docChanged || update.selectionSet) {
            const nextSelection = selectionState(update.view)
            if (
              !lastSelectionRef.current ||
              !writeSelectionStatesEqual(lastSelectionRef.current, nextSelection)
            ) {
              lastSelectionRef.current = nextSelection
              onSelectionChangeRef.current(nextSelection)
            }
            const activeLine = update.state.doc.lineAt(update.state.selection.main.head).number
            if (activeLine !== lastReportedLineRef.current) {
              lastReportedLineRef.current = activeLine
              onActiveLineChangeRef.current?.(activeLine)
            }
            updateSlashTriggerRef.current(update.view)
          }
          if (
            update.docChanged &&
            !externalValueSync &&
            !termPropagationSync &&
            typeof window !== 'undefined' &&
            window.localStorage?.getItem('workwise.write.autoTermPropagation') === '1'
          ) {
            const seed = termReplacementSeedFromUpdate(update)
            if (seed) {
              const content = docText()
              const rawPropagationChanges = [
                ...buildWriteTermPropagationChanges(content, seed),
                ...buildWriteCanonicalTermPropagationChanges(content, seed)
              ]
              const seenPropagationChanges = new Set<string>()
              const propagationChanges = rawPropagationChanges.filter((change) => {
                const key = `${change.from}:${change.to}`
                if (seenPropagationChanges.has(key)) return false
                seenPropagationChanges.add(key)
                return true
              })
              if (propagationChanges.length > 0) {
                update.view.dispatch({
                  changes: propagationChanges,
                  annotations: termPropagationAnnotation.of(true)
                })
              }
            }
          }
        })
      ]
    })

    const view = new EditorView({
      state,
      parent: hostRef.current
    })
    viewRef.current = view
    lastEmittedValueRef.current = valueRef.current
    const initialSelection = selectionState(view)
    lastSelectionRef.current = initialSelection
    onSelectionChangeRef.current(initialSelection)

    let geometryFrame = 0
    const refreshSelectionGeometry = (): void => {
      if (geometryFrame) return
      geometryFrame = window.requestAnimationFrame(() => {
        geometryFrame = 0
        if (view.state.selection.ranges.every((range) => range.empty)) return
        const nextSelection = selectionState(view)
        lastSelectionRef.current = nextSelection
        onSelectionChangeRef.current(nextSelection)
      })
    }
    view.scrollDOM.addEventListener('scroll', refreshSelectionGeometry, { passive: true })
    window.addEventListener('resize', refreshSelectionGeometry, { passive: true })
    window.visualViewport?.addEventListener('resize', refreshSelectionGeometry, { passive: true })
    window.visualViewport?.addEventListener('scroll', refreshSelectionGeometry, { passive: true })

    return () => {
      if (geometryFrame) window.cancelAnimationFrame(geometryFrame)
      view.scrollDOM.removeEventListener('scroll', refreshSelectionGeometry)
      window.removeEventListener('resize', refreshSelectionGeometry)
      window.visualViewport?.removeEventListener('resize', refreshSelectionGeometry)
      window.visualViewport?.removeEventListener('scroll', refreshSelectionGeometry)
      view.destroy()
      viewRef.current = null
      themeCompartmentRef.current = null
      livePreviewCompartmentRef.current = null
      editableCompartmentRef.current = null
    }
  }, [])

  useEffect(() => {
    const view = viewRef.current
    const themeCompartment = themeCompartmentRef.current
    const livePreviewCompartment = livePreviewCompartmentRef.current
    const editableCompartment = editableCompartmentRef.current
    if (!view || !themeCompartment || !livePreviewCompartment || !editableCompartment) return
    view.dispatch({
      effects: [
        themeCompartment.reconfigure(buildEditorTheme(appearance)),
        livePreviewCompartment.reconfigure(
          appearance === 'live' && livePreviewEnabled
            ? writeMarkdownLivePreviewExtensions(filePath, workspaceRoot ?? undefined)
            : writeMarkdownSourceExtensions()
        ),
        editableCompartment.reconfigure(buildInteractionExtensions(readOnly, appearance))
      ]
    })
  }, [appearance, filePath, workspaceRoot, livePreviewEnabled, readOnly])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    // The value usually round-trips from our own onChange emit; comparing the
    // reference first avoids re-serialising the whole document per keystroke.
    if (value === lastEmittedValueRef.current) return
    const current = view.state.doc.toString()
    if (current === value) {
      lastEmittedValueRef.current = value
      return
    }
    const nextLength = value.length
    const { anchor, head } = view.state.selection.main
    lastEmittedValueRef.current = value
    view.dispatch({
      changes: { from: 0, to: current.length, insert: value },
      annotations: externalValueSyncAnnotation.of(true),
      selection: EditorSelection.single(
        Math.min(anchor, nextLength),
        Math.min(head, nextLength)
      )
    })
  }, [value])

  const hadCommentsRef = useRef(false)
  const hadInlineDiffHunksRef = useRef(false)
  const hadCitationSourcesRef = useRef(false)
  const hadStandardAuditsRef = useRef(false)

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const hasComments = comments.length > 0 || activeCommentId !== null
    if (!hasComments && !hadCommentsRef.current) return
    hadCommentsRef.current = hasComments
    const anchors = resolveTrackedCommentAnchors(view.state.doc.toString(), comments)
    view.dispatch({
      effects: [
        setWriteCommentsEffect.of(anchors),
        setActiveWriteCommentEffect.of(activeCommentId)
      ]
    })
  }, [comments, activeCommentId, value])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const hasHunks = inlineDiffHunks.length > 0
    if (!hasHunks && !hadInlineDiffHunksRef.current) return
    hadInlineDiffHunksRef.current = hasHunks
    view.dispatch({
      effects: hasHunks
        ? setInlineDiffHunksEffect.of(inlineDiffHunks)
        : clearInlineDiffEffect.of(null)
    })
  }, [inlineDiffHunks])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const hasSources = Object.keys(citationSources).length > 0
    if (!hasSources && !hadCitationSourcesRef.current) return
    hadCitationSourcesRef.current = hasSources
    view.dispatch({
      effects: setCitationSourcesEffect.of(citationSources)
    })
  }, [citationSources])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const hasAudits = Object.keys(standardAudits).length > 0
    if (!hasAudits && !hadStandardAuditsRef.current) return
    hadStandardAuditsRef.current = hasAudits
    view.dispatch({
      effects: setStandardAuditEffect.of(standardAudits)
    })
  }, [standardAudits])

  const slashItems = slashState ? filterWriteSlashCommands(slashState.query) : []
  slashStateRef.current = slashState
  slashSelectedIndexRef.current = slashSelectedIndex

  const applySlashItem = useCallback((item: WriteSlashCommandItem) => {
    const view = viewRef.current
    const current = slashStateRef.current
    if (!view || !current) return
    const from = Math.min(current.from, view.state.doc.length)
    const to = Math.min(current.to, view.state.doc.length)
    setSlashState(null)
    setSlashSelectedIndex(0)

    const dispatchInsert = (text: string, cursorOffset: number): void => {
      const liveView = viewRef.current
      if (!liveView) return
      const safeFrom = Math.min(from, liveView.state.doc.length)
      const safeTo = Math.min(to, liveView.state.doc.length)
      liveView.dispatch({
        changes: { from: safeFrom, to: safeTo, insert: text },
        selection: EditorSelection.cursor(safeFrom + cursorOffset),
        scrollIntoView: true
      })
      liveView.focus()
    }

    if (item.asyncResolve) {
      void resolveWorkspaceEngineeringSlashCommand(item.id, {
        workspaceRoot: workspaceRootRef.current || undefined,
        currentFilePath: filePathRef.current || undefined
      }).then((resolved) => {
        const result = resolved ?? item.insert(new Date())
        dispatchInsert(result.text, result.cursorOffset)
      })
      return
    }

    const { text, cursorOffset } = item.insert(new Date())
    dispatchInsert(text, cursorOffset)
  }, [])

  openFindBarRef.current = (withReplace: boolean, view: EditorView) => {
    const sel = view.state.selection.main
    if (!sel.empty && sel.to - sel.from <= 120) {
      const selected = view.state.sliceDoc(sel.from, sel.to)
      if (!selected.includes('\n')) setFindQuery(selected)
    }
    setFindOpen(true)
    if (withReplace) setReplaceOpen(true)
    window.requestAnimationFrame(() => {
      findInputRef.current?.focus()
      findInputRef.current?.select()
    })
  }

  updateSlashTriggerRef.current = (view: EditorView) => {
    if (readOnlyRef.current) {
      if (slashStateRef.current) setSlashState(null)
      return
    }
    const sel = view.state.selection.main
    if (!sel.empty) {
      if (slashStateRef.current) setSlashState(null)
      return
    }
    const line = view.state.doc.lineAt(sel.head)
    const beforeCursor = line.text.slice(0, sel.head - line.from)
    const match = beforeCursor.match(/(?:^|\s)\/([a-zA-Z0-9\u4e00-\u9fa5_-]{0,16})$/)
    if (!match) {
      if (slashStateRef.current) setSlashState(null)
      return
    }
    const slashOffsetInBefore = beforeCursor.lastIndexOf('/')
    const from = line.from + slashOffsetInBefore
    const coords = view.coordsAtPos(sel.head)
    const hostRect = hostRef.current?.getBoundingClientRect()
    const left = coords && hostRect ? Math.max(8, Math.min(coords.left - hostRect.left, Math.max(8, hostRect.width - 260))) : 24
    const top = coords && hostRect ? Math.max(8, coords.bottom - hostRect.top + 6) : 48
    setSlashState({ from, to: sel.head, query: match[1] ?? '', left, top })
    setSlashSelectedIndex(0)
  }

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    if (!findOpen || !findQuery) {
      setFindMatches([])
      setFindActiveIndex(0)
      view.dispatch({ effects: setFindHighlightsEffect.of({ matches: [], activeIndex: -1 }) })
      return
    }
    const matches = computeFindMatches(view.state.doc.toString(), findQuery, findCaseSensitive, {
      regex: findRegex,
      wholeWord: findWholeWord
    })
    setFindMatches(matches)
    const nextIndex = matches.length === 0 ? 0 : Math.min(findActiveIndex, matches.length - 1)
    setFindActiveIndex(nextIndex)
    view.dispatch({ effects: setFindHighlightsEffect.of({ matches, activeIndex: matches.length > 0 ? nextIndex : -1 }) })
  }, [findOpen, findQuery, findCaseSensitive, findRegex, findWholeWord, value])

  const jumpToMatch = useCallback((nextIdx: number) => {
    const view = viewRef.current
    if (!view || findMatches.length === 0) return
    const wrapped = ((nextIdx % findMatches.length) + findMatches.length) % findMatches.length
    setFindActiveIndex(wrapped)
    const match = findMatches[wrapped]
    view.dispatch({
      effects: setFindHighlightsEffect.of({ matches: findMatches, activeIndex: wrapped }),
      selection: EditorSelection.range(match.from, match.to),
      scrollIntoView: true
    })
  }, [findMatches])

  const replaceCurrentMatch = useCallback(() => {
    const view = viewRef.current
    if (!view || readOnly || findMatches.length === 0) return
    const match = findMatches[Math.min(findActiveIndex, findMatches.length - 1)]
    if (!match) return
    view.dispatch({
      changes: { from: match.from, to: match.to, insert: replaceText },
      selection: EditorSelection.cursor(match.from + replaceText.length),
      scrollIntoView: true
    })
  }, [findMatches, findActiveIndex, replaceText, readOnly])

  const replaceAllMatches = useCallback(() => {
    const view = viewRef.current
    if (!view || readOnly || findMatches.length === 0) return
    view.dispatch({
      changes: findMatches.map((m) => ({ from: m.from, to: m.to, insert: replaceText }))
    })
  }, [findMatches, replaceText, readOnly])

  useEffect(() => {
    const view = viewRef.current
    if (!view || !scrollToLine || scrollToLine.line < 1) return
    const lineNum = Math.min(scrollToLine.line, view.state.doc.lines)
    const line = view.state.doc.line(lineNum)
    view.dispatch({
      selection: line.to > line.from ? EditorSelection.range(line.from, line.to) : EditorSelection.cursor(line.from),
      scrollIntoView: true
    })
    view.focus()
  }, [scrollToLine])

  useEffect(() => {
    if (!handleRef) return
    handleRef.current = {
      getProjectionText: (): string => viewRef.current?.state.doc.toString() ?? '',
      applyProjectedReplacement: (
        range: { from: number; to: number },
        expected: string,
        replacement: string
      ): boolean => {
        const view = viewRef.current
        if (!view || readOnly) return false
        const doc = view.state.doc.toString()
        if (range.from < 0 || range.to > doc.length || range.to < range.from) return false
        if (doc.slice(range.from, range.to) !== expected) return false
        view.dispatch({
          changes: { from: range.from, to: range.to, insert: replacement },
          selection: EditorSelection.cursor(range.from + replacement.length),
          scrollIntoView: true
        })
        return true
      },
      insertAtCursor: (text: string): boolean => {
        const view = viewRef.current
        if (!view || readOnly) return false
        const { from, to } = view.state.selection.main
        const doc = view.state.doc.toString()
        const prefix = from > 0 && !doc.slice(0, from).endsWith('\n') ? '\n\n' : from > 0 && !doc.slice(0, from).endsWith('\n\n') ? '\n' : ''
        const suffix = to < doc.length && !doc.slice(to).startsWith('\n') ? '\n\n' : ''
        const inserted = `${prefix}${text}${suffix}`
        view.dispatch({
          changes: { from, to, insert: inserted },
          selection: EditorSelection.cursor(from + inserted.length),
          scrollIntoView: true
        })
        view.focus()
        return true
      },
      navigateDiffHunk: (direction: 'prev' | 'next'): void => {
        const view = viewRef.current
        if (!view) return
        navigateInlineDiffHunkInView(view, direction)
      },
      scrollToOffset: (offset: number): void => {
        const view = viewRef.current
        if (!view) return
        const pos = Math.max(0, Math.min(view.state.doc.length, offset))
        view.dispatch({
          selection: EditorSelection.cursor(pos),
          scrollIntoView: true
        })
        view.focus()
      }
    }
    return () => {
      if (handleRef) handleRef.current = null
    }
  }, [handleRef, readOnly])

  useEffect(() => {
    if (!slashState) return
    const onKeyDown = (event: KeyboardEvent): void => {
      const items = filterWriteSlashCommands(slashState.query)
      if (event.key === 'Escape') {
        event.preventDefault()
        setSlashState(null)
        return
      }
      if (items.length === 0) return
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setSlashSelectedIndex((i) => (i + 1) % items.length)
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        setSlashSelectedIndex((i) => (i - 1 + items.length) % items.length)
      } else if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault()
        const picked = items[Math.min(slashSelectedIndexRef.current, items.length - 1)]
        if (picked) applySlashItem(picked)
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [slashState, applySlashItem])

  return (
    <div className="relative flex h-full min-h-0 w-full min-w-0 flex-col">
      {findOpen ? (
        <div
          role="search"
          aria-label={isZh ? '文档内查找与替换' : 'Find and replace'}
          className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-ds-border bg-ds-subtle/90 px-3 py-1.5 text-[12px]"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault()
              setFindOpen(false)
              viewRef.current?.focus()
            }
          }}
        >
          <input
            ref={findInputRef}
            type="text"
            value={findQuery}
            onChange={(e) => setFindQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                jumpToMatch(e.shiftKey ? findActiveIndex - 1 : findActiveIndex + 1)
              }
            }}
            placeholder={isZh ? '查找…' : 'Find…'}
            className="h-7 min-w-[110px] max-w-[180px] flex-1 rounded-md border border-ds-border bg-ds-card px-2 text-[12px] text-ds-ink outline-none focus:border-accent"
          />
          <span className="min-w-[44px] shrink-0 whitespace-nowrap text-center text-[11px] tabular-nums text-ds-faint">
            {findMatches.length > 0 ? `${Math.min(findActiveIndex + 1, findMatches.length)}/${findMatches.length}` : '0/0'}
          </span>
          <button type="button" onClick={() => jumpToMatch(findActiveIndex - 1)} disabled={findMatches.length === 0} aria-label={isZh ? '上一个匹配' : 'Previous match'} className="shrink-0 whitespace-nowrap rounded p-1 text-ds-muted hover:bg-ds-hover disabled:opacity-40"><ChevronUp className="h-3.5 w-3.5" /></button>
          <button type="button" onClick={() => jumpToMatch(findActiveIndex + 1)} disabled={findMatches.length === 0} aria-label={isZh ? '下一个匹配' : 'Next match'} className="shrink-0 whitespace-nowrap rounded p-1 text-ds-muted hover:bg-ds-hover disabled:opacity-40"><ChevronDown className="h-3.5 w-3.5" /></button>
          <button
            type="button"
            onClick={() => setFindCaseSensitive((v) => !v)}
            aria-pressed={findCaseSensitive}
            title={isZh ? '区分大小写' : 'Match case'}
            className={`shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-semibold ${findCaseSensitive ? 'bg-accent/15 text-accent' : 'text-ds-muted hover:bg-ds-hover'}`}
          >
            Aa
          </button>
          <button
            type="button"
            onClick={() => setFindWholeWord((v) => !v)}
            aria-pressed={findWholeWord}
            title={isZh ? '全词匹配' : 'Match whole word'}
            className={`shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-semibold ${findWholeWord ? 'bg-accent/15 text-accent' : 'text-ds-muted hover:bg-ds-hover'}`}
          >
            \b
          </button>
          <button
            type="button"
            onClick={() => setFindRegex((v) => !v)}
            aria-pressed={findRegex}
            title={isZh ? '正则表达式' : 'Regular expression'}
            className={`shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold ${findRegex ? 'bg-accent/15 text-accent' : 'text-ds-muted hover:bg-ds-hover'}`}
          >
            .*
          </button>
          {!readOnly ? (
            <button
              type="button"
              onClick={() => setReplaceOpen((v) => !v)}
              aria-pressed={replaceOpen}
              title={isZh ? '替换' : 'Replace'}
              className={`shrink-0 whitespace-nowrap rounded p-1 ${replaceOpen ? 'bg-accent/15 text-accent' : 'text-ds-muted hover:bg-ds-hover'}`}
            >
              <Replace className="h-3.5 w-3.5" />
            </button>
          ) : null}
          {replaceOpen && !readOnly ? (
            <>
              <input
                type="text"
                value={replaceText}
                onChange={(e) => setReplaceText(e.target.value)}
                placeholder={isZh ? '替换为…' : 'Replace with…'}
                className="h-7 min-w-[110px] max-w-[180px] flex-1 rounded-md border border-ds-border bg-ds-card px-2 text-[12px] text-ds-ink outline-none focus:border-accent"
              />
              <button type="button" onClick={replaceCurrentMatch} disabled={findMatches.length === 0} className="shrink-0 whitespace-nowrap rounded-md border border-ds-border px-2 py-0.5 text-[11px] text-ds-ink hover:bg-ds-hover disabled:opacity-40">{isZh ? '替换' : 'Replace'}</button>
              <button type="button" onClick={replaceAllMatches} disabled={findMatches.length === 0} className="shrink-0 whitespace-nowrap rounded-md border border-ds-border px-2 py-0.5 text-[11px] text-ds-ink hover:bg-ds-hover disabled:opacity-40">{isZh ? '全部替换' : 'All'}</button>
            </>
          ) : null}
          <button type="button" onClick={() => { setFindOpen(false); viewRef.current?.focus() }} aria-label={isZh ? '关闭查找' : 'Close find'} className="ml-auto shrink-0 whitespace-nowrap rounded p-1 text-ds-faint hover:bg-ds-hover hover:text-ds-ink"><X className="h-3.5 w-3.5" /></button>
        </div>
      ) : null}
      <div ref={hostRef} className="write-codemirror-host relative flex min-h-0 w-full min-w-0 flex-1">
        {slashState && slashItems.length > 0 ? (
          <div
            role="listbox"
            aria-label={isZh ? '斜杠快捷命令' : 'Slash commands'}
            style={{ left: slashState.left, top: slashState.top }}
            className="absolute z-40 max-h-64 w-64 overflow-y-auto rounded-xl border border-ds-border bg-ds-card p-1 shadow-xl"
          >
            {slashItems.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={idx === slashSelectedIndex}
                onMouseDown={(e) => {
                  e.preventDefault()
                  applySlashItem(item)
                }}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] transition ${
                  idx === slashSelectedIndex ? 'bg-accent/12 text-accent' : 'text-ds-ink hover:bg-ds-hover'
                }`}
              >
                <span className="font-medium">{isZh ? item.labelZh : item.labelEn}</span>
                <span className="truncate text-[11px] text-ds-faint">{isZh ? item.descriptionZh : item.descriptionEn}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  )
}
