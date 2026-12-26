import { describe, expect, it } from 'vitest'
import {
  resolveComposerTextareaLayout,
  shouldSuppressRunawayKeyRepeat,
  type RunawayRepeatState
} from './use-composer-draft'

describe('resolveComposerTextareaLayout', () => {
  it('keeps the shared composer at its configured practical minimum', () => {
    expect(resolveComposerTextareaLayout(28, 104, 240)).toEqual({
      height: 104,
      overflowY: 'hidden'
    })
  })

  it('grows with multi-line writing instructions', () => {
    expect(resolveComposerTextareaLayout(168, 104, 240)).toEqual({
      height: 168,
      overflowY: 'hidden'
    })
  })

  it('uses internal scrolling beyond the bounded maximum', () => {
    expect(resolveComposerTextareaLayout(420, 104, 240)).toEqual({
      height: 240,
      overflowY: 'auto'
    })
  })
})

describe('shouldSuppressRunawayKeyRepeat', () => {
  const keyEvt = (key: string, repeat: boolean) => ({
    key,
    repeat,
    ctrlKey: false,
    metaKey: false,
    altKey: false
  })

  it('never blocks normal key taps, Backspace, Delete, arrows, or whitespace repeats', () => {
    const state: RunawayRepeatState = { key: '', count: 0 }
    for (let i = 0; i < 30; i += 1) {
      expect(shouldSuppressRunawayKeyRepeat(state, keyEvt('2', false))).toBe(false)
    }
    for (const special of ['Backspace', 'Delete', 'ArrowLeft', 'ArrowRight', ' ', 'Enter']) {
      for (let i = 0; i < 40; i += 1) {
        expect(shouldSuppressRunawayKeyRepeat(state, keyEvt(special, true))).toBe(false)
      }
    }
  })

  it('suppresses runaway digit key-repeat floods after 8 repeats while allowing short symbol repeats', () => {
    const state: RunawayRepeatState = { key: '', count: 0 }
    expect(shouldSuppressRunawayKeyRepeat(state, keyEvt('2', false))).toBe(false)
    for (let i = 1; i <= 8; i += 1) {
      expect(shouldSuppressRunawayKeyRepeat(state, keyEvt('2', true))).toBe(false)
    }
    // 9th consecutive repeat of digit `2` is suppressed (stops VM dropped-KeyUp floods)
    expect(shouldSuppressRunawayKeyRepeat(state, keyEvt('2', true))).toBe(true)
    expect(shouldSuppressRunawayKeyRepeat(state, keyEvt('2', true))).toBe(true)

    // Typing a new key immediately resets the guard
    expect(shouldSuppressRunawayKeyRepeat(state, keyEvt('3', false))).toBe(false)

    // Markdown dividers like `------------` allow up to 16 symbol repeats
    expect(shouldSuppressRunawayKeyRepeat(state, keyEvt('-', false))).toBe(false)
    for (let i = 1; i <= 16; i += 1) {
      expect(shouldSuppressRunawayKeyRepeat(state, keyEvt('-', true))).toBe(false)
    }
    expect(shouldSuppressRunawayKeyRepeat(state, keyEvt('-', true))).toBe(true)
  })
})
