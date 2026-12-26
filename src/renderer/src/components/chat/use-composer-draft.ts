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

export type RunawayRepeatState = {
  key: string
  count: number
}

const MAX_ALPHANUMERIC_KEY_REPEAT = 8
const MAX_SYMBOL_KEY_REPEAT = 16

/**
 * Guard against virtualized-keyboard dropped-KeyUp floods (e.g. Parallels / RDP
 * Windows guests where a missed WM_KEYUP repeats a single digit like `2222...`
 * indefinitely at 30 chars/sec). Never blocks navigation, Backspace/Delete,
 * whitespace, modifier shortcuts, or normal key taps (`repeat === false`).
 */
export function shouldSuppressRunawayKeyRepeat(
  state: RunawayRepeatState,
  event: { key: string; repeat: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean }
): boolean {
  if (
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.key.length !== 1 ||
    /\s/.test(event.key)
  ) {
    state.key = ''
    state.count = 0
    return false
  }
  if (!event.repeat) {
    state.key = event.key
    state.count = 0
    return false
  }
  if (state.key !== event.key) {
    state.key = event.key
    state.count = 1
    return false
  }
  state.count += 1
  const limit = /^[0-9a-zA-Z]$/.test(event.key) ? MAX_ALPHANUMERIC_KEY_REPEAT : MAX_SYMBOL_KEY_REPEAT
  return state.count > limit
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
  onKeyUp: () => void
  onCompositionStart: () => void
  onCompositionEnd: () => void
  isComposingEvent: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => boolean
  shouldSuppressKeyRepeat: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => boolean
} {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const composingRef = useRef(false)
  const previousInputRef = useRef(input)
  const lastHeightRef = useRef<number>(0)
  const lastOverflowRef = useRef<'auto' | 'hidden' | ''>('')
  const lastBoundsRef = useRef<{ minHeight: number; maxHeight: number }>({ minHeight, maxHeight })
  const repeatStateRef = useRef<RunawayRepeatState>({ key: '', count: 0 })
  const [focused, setFocused] = useState(false)

  const applyLayout = useCallback((el: HTMLTextAreaElement, layout: { height: number; overflowY: 'auto' | 'hidden' }, resetScrollToTop: boolean, previousScrollTop: number) => {
    if (lastHeightRef.current !== layout.height) {
      el.style.height = `${layout.height}px`
      lastHeightRef.current = layout.height
    }
    if (lastOverflowRef.current !== layout.overflowY) {
      el.style.overflowY = layout.overflowY
      lastOverflowRef.current = layout.overflowY
    }
    if (resetScrollToTop || layout.overflowY === 'hidden') {
      if (el.scrollTop !== 0) el.scrollTop = 0
    } else if (el.scrollTop !== previousScrollTop) {
      el.scrollTop = previousScrollTop
    }
  }, [])

  const resizeTextarea = useCallback((resetScrollToTop = false, allowCollapse = true) => {
    const el = textareaRef.current
    if (!el) return

    const safeMin = Math.max(1, Math.min(minHeight, maxHeight))
    const safeMax = Math.max(safeMin, maxHeight)

    // Fast path for empty input: zero scrollHeight read or layout reflow.
    if (el.value.length === 0) {
      applyLayout(el, { height: safeMin, overflowY: 'hidden' }, true, 0)
      return
    }

    // Fast path while typing/growing: avoid collapsing `height = '0px'` (which forces
    // a synchronous full layout reflow and destabilizes Windows IME composition).
    if (!allowCollapse) {
      if (lastHeightRef.current >= safeMax && lastOverflowRef.current === 'auto') {
        return
      }
      const naturalScrollHeight = el.scrollHeight
      if (lastHeightRef.current >= safeMin && naturalScrollHeight <= lastHeightRef.current) {
        return
      }
      const layout = resolveComposerTextareaLayout(naturalScrollHeight, safeMin, safeMax)
      applyLayout(el, layout, resetScrollToTop, el.scrollTop)
      return
    }

    const previousScrollTop = el.scrollTop
    el.style.height = '0px'
    const layout = resolveComposerTextareaLayout(el.scrollHeight, safeMin, safeMax)
    el.style.height = `${layout.height}px`
    lastHeightRef.current = layout.height
    if (lastOverflowRef.current !== layout.overflowY) {
      el.style.overflowY = layout.overflowY
      lastOverflowRef.current = layout.overflowY
    }
    if (resetScrollToTop || layout.overflowY === 'hidden') {
      el.scrollTop = 0
    } else {
      el.scrollTop = previousScrollTop
    }
  }, [applyLayout, maxHeight, minHeight])

  useLayoutEffect(() => {
    const el = textareaRef.current
    const prev = previousInputRef.current
    previousInputRef.current = input
    const boundsChanged =
      lastBoundsRef.current.minHeight !== minHeight || lastBoundsRef.current.maxHeight !== maxHeight
    lastBoundsRef.current = { minHeight, maxHeight }
    // When a multi-line or evidence prompt is injected programmatically (e.g.
    // "Send to Survey AI") while the textarea is unfocused or replacing empty
    // text, keep the top of the draft visible so the first line is never clipped.
    const isProgrammaticLongDraft =
      Boolean(el) &&
      typeof document !== 'undefined' &&
      document.activeElement !== el &&
      input.length > 0 &&
      (prev.trim().length === 0 || (input !== prev && input.includes('\n')))
    const grewWithoutShrink =
      !boundsChanged &&
      !isProgrammaticLongDraft &&
      lastHeightRef.current > 0 &&
      input.length >= prev.length
    const allowCollapse = !composingRef.current && !grewWithoutShrink
    resizeTextarea(isProgrammaticLongDraft, allowCollapse)
    if (isProgrammaticLongDraft && el) {
      try {
        el.setSelectionRange(0, 0)
      } catch {
        // Ignore selection errors on disabled/detached inputs.
      }
      el.scrollTop = 0
    }
  }, [canCompose, input, maxHeight, minHeight, resizeTextarea])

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
      frame = window.requestAnimationFrame(() => resizeTextarea(false, true))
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
    onBlur: () => {
      repeatStateRef.current.key = ''
      repeatStateRef.current.count = 0
      setFocused(false)
    },
    onKeyUp: () => {
      repeatStateRef.current.key = ''
      repeatStateRef.current.count = 0
    },
    onCompositionStart: () => {
      composingRef.current = true
      repeatStateRef.current.key = ''
      repeatStateRef.current.count = 0
    },
    onCompositionEnd: () => {
      composingRef.current = false
      resizeTextarea(false, true)
    },
    isComposingEvent: (event) =>
      event.nativeEvent.isComposing || composingRef.current || event.keyCode === 229,
    shouldSuppressKeyRepeat: (event) =>
      shouldSuppressRunawayKeyRepeat(repeatStateRef.current, event)
  }
}
