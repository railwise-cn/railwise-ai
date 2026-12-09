import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement
} from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown } from 'lucide-react'

const OPEN_EVENT = 'railwise:anchored-menu-open'

export type AccessibleSelectOption<T extends string = string> = {
  value: T
  label: string
  description?: string
  disabled?: boolean
}

export type AccessibleSelectProps<T extends string = string> = {
  value: T
  options: ReadonlyArray<AccessibleSelectOption<T>>
  onChange: (value: T) => void
  ariaLabel: string
  testId?: string
  id?: string
  placeholder?: string
  disabled?: boolean
  className?: string
  maxHeight?: number
  align?: 'start' | 'end'
}

type PopupPlacement = {
  left: number
  top: number
  width: number
  maxHeight: number
  side: 'top' | 'bottom'
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max))
}

function computeSelectPlacement(input: {
  anchor: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom' | 'width'>
  viewport: { width: number; height: number; left: number; top: number }
  contentHeight: number
  maxHeight: number
  scale: number
  align: 'start' | 'end'
}): PopupPlacement {
  const zoom = Number.isFinite(input.scale) && input.scale > 0 ? input.scale : 1
  const margin = 10
  const gap = 6
  const leftEdge = input.viewport.left / zoom
  const topEdge = input.viewport.top / zoom
  const viewportWidth = Math.max(0, input.viewport.width / zoom)
  const viewportHeight = Math.max(0, input.viewport.height / zoom)
  const inset = Math.min(margin, viewportWidth / 4, viewportHeight / 4)
  const preferredWidth = Math.max(input.anchor.width / zoom, 180)
  const width = Math.max(0, Math.min(preferredWidth, viewportWidth - inset * 2))
  const left = clamp(
    input.align === 'end' ? input.anchor.right / zoom - width : input.anchor.left / zoom,
    leftEdge + inset,
    leftEdge + viewportWidth - inset - width
  )
  const below = Math.max(0, topEdge + viewportHeight - input.anchor.bottom / zoom - inset - gap)
  const above = Math.max(0, input.anchor.top / zoom - topEdge - inset - gap)
  const targetHeight = Math.min(Math.max(0, input.contentHeight), input.maxHeight)
  const side: 'top' | 'bottom' = below >= targetHeight || below >= above ? 'bottom' : 'top'
  const availableHeight = Math.min(side === 'bottom' ? below : above, viewportHeight - inset * 2)
  const boundedHeight = Math.max(0, Math.min(input.maxHeight, availableHeight))
  const visibleHeight = Math.min(targetHeight, boundedHeight)
  const top = clamp(
    side === 'bottom' ? input.anchor.bottom / zoom + gap : input.anchor.top / zoom - gap - visibleHeight,
    topEdge + inset,
    topEdge + viewportHeight - inset - visibleHeight
  )
  return { left, top, width, maxHeight: boundedHeight, side }
}

function enabledOptionButtons(listbox: HTMLElement): HTMLButtonElement[] {
  return [...listbox.querySelectorAll<HTMLButtonElement>('[role="option"]')].filter(
    (option) => !option.disabled && option.getAttribute('aria-disabled') !== 'true'
  )
}

export function AccessibleSelect<T extends string = string>({
  value,
  options,
  onChange,
  ariaLabel,
  testId,
  id,
  placeholder,
  disabled = false,
  className = '',
  maxHeight = 320,
  align = 'start'
}: AccessibleSelectProps<T>): ReactElement {
  const reactId = useId()
  const listboxId = `${reactId}-listbox`
  const triggerRef = useRef<HTMLButtonElement>(null)
  const listboxRef = useRef<HTMLDivElement>(null)
  const pendingFocusMode = useRef<'selected' | 'first' | 'last'>('selected')
  const [open, setOpen] = useState(false)
  const [placement, setPlacement] = useState<PopupPlacement | null>(null)

  const selectedOption = options.find((opt) => opt.value === value)
  const displayLabel = selectedOption?.label ?? placeholder ?? ''

  const closePopup = useCallback((restoreFocus = false): void => {
    setOpen(false)
    if (restoreFocus) {
      triggerRef.current?.focus({ preventScroll: true })
    }
  }, [])

  const openPopup = useCallback(
    (focusMode: 'selected' | 'first' | 'last' = 'selected'): void => {
      if (disabled) return
      pendingFocusMode.current = focusMode
      setOpen(true)
    },
    [disabled]
  )

  const selectValue = useCallback(
    (nextValue: T): void => {
      setOpen(false)
      if (nextValue !== value) {
        onChange(nextValue)
      }
      triggerRef.current?.focus({ preventScroll: true })
    },
    [onChange, value]
  )

  const updatePlacement = useCallback((): void => {
    const trigger = triggerRef.current
    const listbox = listboxRef.current
    if (!trigger || !listbox || typeof window === 'undefined') return
    const viewport = window.visualViewport
    const bodyZoom = Number.parseFloat(window.getComputedStyle(document.body).zoom)
    const next = computeSelectPlacement({
      anchor: trigger.getBoundingClientRect(),
      viewport: {
        width: viewport?.width ?? window.innerWidth,
        height: viewport?.height ?? window.innerHeight,
        left: viewport?.offsetLeft ?? 0,
        top: viewport?.offsetTop ?? 0
      },
      contentHeight: listbox.scrollHeight + 2,
      maxHeight,
      scale: bodyZoom,
      align
    })
    setPlacement((previous) =>
      previous &&
      previous.left === next.left &&
      previous.top === next.top &&
      previous.width === next.width &&
      previous.maxHeight === next.maxHeight &&
      previous.side === next.side
        ? previous
        : next
    )
  }, [align, maxHeight])

  useEffect(() => {
    if (disabled && open) {
      setOpen(false)
    }
  }, [disabled, open])

  useLayoutEffect(() => {
    if (!open) {
      setPlacement(null)
      return
    }
    updatePlacement()
    const listbox = listboxRef.current
    if (!listbox) return
    const items = enabledOptionButtons(listbox)
    if (items.length === 0) return
    const mode = pendingFocusMode.current
    const target =
      mode === 'first'
        ? items[0]
        : mode === 'last'
          ? items[items.length - 1]
          : items.find((item) => item.getAttribute('aria-selected') === 'true') ?? items[0]
    target?.focus({ preventScroll: true })
    target?.scrollIntoView?.({ block: 'nearest' })
  }, [open, updatePlacement])

  useEffect(() => {
    if (!open || typeof document === 'undefined' || typeof window === 'undefined') return
    let frame = 0
    const scheduleUpdate = (): void => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(updatePlacement)
    }
    const isInside = (target: EventTarget | null): boolean =>
      target instanceof Node &&
      Boolean(triggerRef.current?.contains(target) || listboxRef.current?.contains(target))
    const handleOutsidePointer = (event: Event): void => {
      if (!isInside(event.target)) {
        setOpen(false)
      }
    }
    const handleAnotherOpen = (event: Event): void => {
      if ((event as CustomEvent<string>).detail !== listboxId) {
        setOpen(false)
      }
    }
    document.addEventListener(OPEN_EVENT, handleAnotherOpen)
    document.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: listboxId }))
    document.addEventListener('pointerdown', handleOutsidePointer, true)
    document.addEventListener('mousedown', handleOutsidePointer, true)
    window.addEventListener('resize', scheduleUpdate)
    window.addEventListener('scroll', scheduleUpdate, true)
    window.visualViewport?.addEventListener('resize', scheduleUpdate)
    window.visualViewport?.addEventListener('scroll', scheduleUpdate)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener(OPEN_EVENT, handleAnotherOpen)
      document.removeEventListener('pointerdown', handleOutsidePointer, true)
      document.removeEventListener('mousedown', handleOutsidePointer, true)
      window.removeEventListener('resize', scheduleUpdate)
      window.removeEventListener('scroll', scheduleUpdate, true)
      window.visualViewport?.removeEventListener('resize', scheduleUpdate)
      window.visualViewport?.removeEventListener('scroll', scheduleUpdate)
    }
  }, [open, listboxId, updatePlacement])

  const handleTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>): void => {
    if (disabled) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (!open) openPopup('selected')
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (!open) openPopup('last')
      return
    }
    if (event.key === 'Home') {
      event.preventDefault()
      if (!open) openPopup('first')
      return
    }
    if (event.key === 'End') {
      event.preventDefault()
      if (!open) openPopup('last')
      return
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      if (open) closePopup(true)
      else openPopup('selected')
      return
    }
    if (event.key === 'Escape' && open) {
      event.preventDefault()
      event.stopPropagation()
      closePopup(true)
    }
  }

  const handleListboxKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closePopup(true)
      return
    }
    if (event.key === 'Tab') {
      closePopup(true)
      return
    }
    const listbox = listboxRef.current
    if (!listbox) return
    const items = enabledOptionButtons(listbox)
    if (items.length === 0) return

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      event.stopPropagation()
      const currentIndex = items.findIndex((item) => item === document.activeElement)
      let nextIndex = 0
      if (event.key === 'Home') {
        nextIndex = 0
      } else if (event.key === 'End') {
        nextIndex = items.length - 1
      } else if (event.key === 'ArrowDown') {
        nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % items.length
      } else {
        nextIndex = currentIndex < 0 ? items.length - 1 : (currentIndex - 1 + items.length) % items.length
      }
      items[nextIndex]?.focus({ preventScroll: true })
      items[nextIndex]?.scrollIntoView?.({ block: 'nearest' })
      return
    }

    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      event.stopPropagation()
      const active = document.activeElement
      if (active instanceof HTMLButtonElement && items.includes(active)) {
        const optionValue = active.getAttribute('data-value') as T | null
        if (optionValue !== null) {
          selectValue(optionValue)
        }
      }
    }
  }

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={listboxId}
        aria-label={ariaLabel}
        aria-disabled={disabled || undefined}
        disabled={disabled}
        data-testid={testId}
        data-value={value}
        onClick={() => {
          if (open) closePopup(false)
          else openPopup('selected')
        }}
        onKeyDown={handleTriggerKeyDown}
        className={`ds-accessible-select-trigger inline-flex h-9 w-full min-w-0 items-center justify-between gap-2 rounded-lg border border-ds-border bg-ds-card px-3 text-left text-[13px] font-normal text-ds-ink shadow-sm outline-none transition hover:border-ds-border-strong focus-visible:border-accent/50 focus-visible:ring-2 focus-visible:ring-accent/30 disabled:cursor-not-allowed disabled:opacity-55 ${className}`}
      >
        <span className={`min-w-0 flex-1 truncate ${selectedOption ? 'text-ds-ink' : 'text-ds-faint'}`}>
          {displayLabel}
        </span>
        <ChevronDown
          className={`h-4 w-4 shrink-0 text-ds-faint transition-transform ${open ? 'rotate-180 text-ds-ink' : ''}`}
          strokeWidth={1.85}
          aria-hidden="true"
        />
      </button>

      {open && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={listboxRef}
              id={listboxId}
              role="listbox"
              aria-label={ariaLabel}
              tabIndex={-1}
              data-side={placement?.side ?? 'bottom'}
              data-testid={testId ? `${testId}-listbox` : undefined}
              className="ds-accessible-select-listbox ds-no-drag fixed z-[1150] overflow-y-auto overscroll-contain rounded-xl border border-ds-border bg-ds-canvas p-1 text-[13px] text-ds-ink shadow-[0_12px_32px_rgba(15,23,42,0.16)] outline-none"
              style={
                placement
                  ? {
                      left: placement.left,
                      top: placement.top,
                      width: placement.width,
                      maxHeight: placement.maxHeight
                    }
                  : { left: 0, top: 0, minWidth: 180, maxHeight }
              }
              onKeyDown={handleListboxKeyDown}
            >
              {options.map((opt) => {
                const selected = opt.value === value
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    aria-disabled={opt.disabled || undefined}
                    disabled={opt.disabled}
                    data-value={opt.value}
                    onClick={() => {
                      if (!opt.disabled) selectValue(opt.value)
                    }}
                    className={`flex w-full min-w-0 items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] leading-5 outline-none transition ${
                      opt.disabled
                        ? 'cursor-not-allowed text-ds-faint opacity-50'
                        : selected
                          ? 'bg-accent/12 font-medium text-accent focus-visible:bg-accent/18'
                          : 'font-normal text-ds-ink hover:bg-ds-hover focus-visible:bg-ds-hover'
                    }`}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{opt.label}</span>
                      {opt.description ? (
                        <span className="block truncate text-[11.5px] font-normal text-ds-muted">
                          {opt.description}
                        </span>
                      ) : null}
                    </span>
                    {selected ? (
                      <Check className="h-3.5 w-3.5 shrink-0 text-accent" strokeWidth={2.2} aria-hidden="true" />
                    ) : null}
                  </button>
                )
              })}
            </div>,
            document.body
          )
        : null}
    </>
  )
}
