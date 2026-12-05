import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react'

type UseComposerDraftOptions = {
  input: string
  canCompose: boolean
  minHeight?: number
  maxHeight?: number
}

export function resolveComposerTextareaLayout(
  scrollHeight: number,
  minHeight = 36,
  maxHeight = 176
): { height: number; overflowY: 'auto' | 'hidden' } {
  const safeMinHeight = Math.max(1, Math.min(minHeight, maxHeight))
  const safeMaxHeight = Math.max(safeMinHeight, maxHeight)
  const contentHeight = Math.max(0, scrollHeight)
  return {
    height: Math.max(safeMinHeight, Math.min(contentHeight, safeMaxHeight)),
    overflowY: contentHeight > safeMaxHeight ? 'auto' : 'hidden'
  }
}

export function useComposerDraft({
  input,
  canCompose,
  minHeight = 36,
  maxHeight = 176
}: UseComposerDraftOptions): {
  textareaRef: React.RefObject<HTMLTextAreaElement | null>
  focused: boolean
  focusComposer: () => void
  onFocus: () => void
  onBlur: () => void
  onCompositionStart: () => void
  onCompositionEnd: () => void
  isComposingEvent: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => boolean
} {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const composingRef = useRef(false)
  const previousInputRef = useRef(input)
  const [focused, setFocused] = useState(false)

  const resizeTextarea = useCallback((resetScrollToTop = false) => {
    const el = textareaRef.current
    if (!el) return

    const previousScrollTop = el.scrollTop
    el.style.height = '0px'
    const layout = resolveComposerTextareaLayout(el.scrollHeight, minHeight, maxHeight)
    el.style.height = `${layout.height}px`
    el.style.overflowY = layout.overflowY
    if (resetScrollToTop || layout.overflowY === 'hidden') {
      el.scrollTop = 0
    } else {
      el.scrollTop = previousScrollTop
    }
  }, [maxHeight, minHeight])

  useLayoutEffect(() => {
    const el = textareaRef.current
    const prev = previousInputRef.current
    previousInputRef.current = input
    // When a multi-line or evidence prompt is injected programmatically (e.g.
    // "Send to Survey AI") while the textarea is unfocused or replacing empty
    // text, keep the top of the draft visible so the first line is never clipped.
    const isProgrammaticLongDraft =
      Boolean(el) &&
      typeof document !== 'undefined' &&
      document.activeElement !== el &&
      input.length > 0 &&
      (prev.trim().length === 0 || (input !== prev && input.includes('\n')))
    resizeTextarea(isProgrammaticLongDraft)
    if (isProgrammaticLongDraft && el) {
      try {
        el.setSelectionRange(0, 0)
      } catch {
        // Ignore selection errors on disabled/detached inputs.
      }
      el.scrollTop = 0
    }
  }, [canCompose, input, resizeTextarea])

  useEffect(() => {
    const el = textareaRef.current
    if (!el || typeof ResizeObserver === 'undefined') return

    let frame = 0
    let previousWidth = el.getBoundingClientRect().width
    const observer = new ResizeObserver(([entry]) => {
      const nextWidth = entry?.contentRect.width ?? el.getBoundingClientRect().width
      if (Math.abs(nextWidth - previousWidth) < 0.5) return
      previousWidth = nextWidth
      window.cancelAnimationFrame(frame)
      frame = window.requestAnimationFrame(() => resizeTextarea(false))
    })

    observer.observe(el)

    return () => {
      window.cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [resizeTextarea])

  const focusComposer = useCallback(() => {
    window.requestAnimationFrame(() => textareaRef.current?.focus())
  }, [])

  return {
    textareaRef,
    focused,
    focusComposer,
    onFocus: () => setFocused(true),
    onBlur: () => setFocused(false),
    onCompositionStart: () => {
      composingRef.current = true
    },
    onCompositionEnd: () => {
      composingRef.current = false
    },
    isComposingEvent: (event) =>
      event.nativeEvent.isComposing || composingRef.current || event.keyCode === 229
  }
}
