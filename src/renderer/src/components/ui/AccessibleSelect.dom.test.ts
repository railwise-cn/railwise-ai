// @vitest-environment happy-dom
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AccessibleSelect, type AccessibleSelectOption } from './AccessibleSelect'

let root: Root
let container: HTMLDivElement

const OPTIONS: AccessibleSelectOption[] = [
  { value: 'auto', label: '自动（推荐）' },
  { value: 'fast', label: '快速模式' },
  { value: 'disabled-opt', label: '不可用模式', disabled: true },
  { value: 'accurate', label: '精准模式' }
]

function ControlledHarness({
  initial = 'auto',
  disabled = false,
  onChangeSpy
}: {
  initial?: string
  disabled?: boolean
  onChangeSpy?: (value: string) => void
}) {
  const [value, setValue] = useState(initial)
  return createElement(AccessibleSelect, {
    value,
    options: OPTIONS,
    ariaLabel: '文档解析模式',
    testId: 'settings-select-doc-mode',
    disabled,
    onChange: (next) => {
      setValue(next)
      onChangeSpy?.(next)
    }
  })
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('AccessibleSelect', () => {
  it('renders a properly named WAI-ARIA combobox and opens a DOM listbox with options on click', async () => {
    const onChangeSpy = vi.fn()
    await act(async () => root.render(createElement(ControlledHarness, { onChangeSpy })))

    const trigger = container.querySelector<HTMLButtonElement>('[data-testid="settings-select-doc-mode"]')!
    expect(trigger).not.toBeNull()
    expect(trigger.getAttribute('role')).toBe('combobox')
    expect(trigger.getAttribute('aria-haspopup')).toBe('listbox')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.getAttribute('aria-label')).toBe('文档解析模式')
    expect(trigger.getAttribute('data-value')).toBe('auto')
    expect(trigger.textContent).toContain('自动（推荐）')
    const controlsId = trigger.getAttribute('aria-controls')
    expect(controlsId).toBeTruthy()
    expect(document.getElementById(controlsId!)).toBeNull()

    await act(async () => trigger.click())

    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    const listbox = document.getElementById(controlsId!)
    expect(listbox).not.toBeNull()
    expect(listbox?.getAttribute('role')).toBe('listbox')
    expect(listbox?.parentElement).toBe(document.body)

    const options = [...listbox!.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(options).toHaveLength(4)
    expect(options[0]!.getAttribute('aria-selected')).toBe('true')
    expect(options[0]!.getAttribute('data-value')).toBe('auto')
    expect(options[2]!.disabled).toBe(true)
    expect(options[2]!.getAttribute('aria-disabled')).toBe('true')

    // Click disabled option does nothing
    await act(async () => options[2]!.click())
    expect(onChangeSpy).not.toHaveBeenCalled()
    expect(document.getElementById(controlsId!)).not.toBeNull()

    // Click enabled option selects, emits onChange, closes listbox, and restores focus to trigger
    await act(async () => options[3]!.click())
    expect(onChangeSpy).toHaveBeenCalledExactlyOnceWith('accurate')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.getAttribute('data-value')).toBe('accurate')
    expect(trigger.textContent).toContain('精准模式')
    expect(document.getElementById(controlsId!)).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('supports full keyboard navigation (ArrowDown, ArrowUp, Home, End, Enter, Space, Escape) skipping disabled options', async () => {
    const onChangeSpy = vi.fn()
    await act(async () => root.render(createElement(ControlledHarness, { initial: 'auto', onChangeSpy })))

    const trigger = container.querySelector<HTMLButtonElement>('[data-testid="settings-select-doc-mode"]')!
    trigger.focus()

    // Open with ArrowDown
    await act(async () => {
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    })
    const listbox = document.querySelector<HTMLElement>('[role="listbox"]')!
    expect(listbox).not.toBeNull()
    const options = [...listbox.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(document.activeElement).toBe(options[0])

    // ArrowDown -> fast
    await act(async () => {
      options[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    })
    expect(document.activeElement).toBe(options[1])

    // ArrowDown -> skips disabled option -> accurate
    await act(async () => {
      options[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    })
    expect(document.activeElement).toBe(options[3])

    // ArrowDown wraps back to auto
    await act(async () => {
      options[3]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    })
    expect(document.activeElement).toBe(options[0])

    // End jumps to last enabled option (accurate)
    await act(async () => {
      options[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }))
    })
    expect(document.activeElement).toBe(options[3])

    // Home jumps to first enabled option (auto)
    await act(async () => {
      options[3]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }))
    })
    expect(document.activeElement).toBe(options[0])

    // ArrowUp wraps to last enabled option (accurate)
    await act(async () => {
      options[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }))
    })
    expect(document.activeElement).toBe(options[3])

    // Escape closes without emitting onChange and restores trigger focus
    await act(async () => {
      options[3]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('[role="listbox"]')).toBeNull()
    expect(onChangeSpy).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(trigger)

    // Re-open with Space, move to fast, select with Enter
    await act(async () => {
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
    })
    const reopened = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    await act(async () => {
      reopened[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    })
    expect(document.activeElement).toBe(reopened[1])
    await act(async () => {
      reopened[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(onChangeSpy).toHaveBeenCalledExactlyOnceWith('fast')
    expect(trigger.getAttribute('data-value')).toBe('fast')
    expect(document.querySelector('[role="listbox"]')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('closes on outside pointer click and keeps only one combobox open at a time', async () => {
    await act(async () =>
      root.render(
        createElement(
          'div',
          {},
          createElement(AccessibleSelect, {
            value: 'auto',
            options: OPTIONS,
            ariaLabel: '第一个下拉',
            testId: 'first-select',
            onChange: vi.fn()
          }),
          createElement(AccessibleSelect, {
            value: 'fast',
            options: OPTIONS,
            ariaLabel: '第二个下拉',
            testId: 'second-select',
            onChange: vi.fn()
          })
        )
      )
    )

    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="first-select"]')!.click())
    expect(document.querySelectorAll('[role="listbox"]')).toHaveLength(1)
    expect(document.querySelector('[role="listbox"]')?.getAttribute('aria-label')).toBe('第一个下拉')

    // Opening second combobox closes the first
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="second-select"]')!.click())
    expect(document.querySelectorAll('[role="listbox"]')).toHaveLength(1)
    expect(document.querySelector('[role="listbox"]')?.getAttribute('aria-label')).toBe('第二个下拉')

    // Outside click dismisses the popup
    await act(async () => {
      document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    })
    expect(document.querySelector('[role="listbox"]')).toBeNull()
  })

  it('does not open when disabled', async () => {
    await act(async () => root.render(createElement(ControlledHarness, { disabled: true })))
    const trigger = container.querySelector<HTMLButtonElement>('[data-testid="settings-select-doc-mode"]')!
    expect(trigger.disabled).toBe(true)
    expect(trigger.getAttribute('aria-disabled')).toBe('true')
    await act(async () => trigger.click())
    expect(document.querySelector('[role="listbox"]')).toBeNull()
  })
})
