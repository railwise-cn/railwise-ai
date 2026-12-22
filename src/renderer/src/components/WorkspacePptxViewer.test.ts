// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'

const { createPptxViewerMock } = vi.hoisted(() => ({
  createPptxViewerMock: vi.fn()
}))

vi.mock('pptx-vanilla-viewer', () => ({
  createPptxViewer: createPptxViewerMock,
  renderToCanvas: vi.fn(),
  exportSlideToSvg: vi.fn(() => '<svg/>'),
  vermilionLightTheme: { colors: { background: '#fbfaf7' }, radius: '0.375rem' },
  vermilionDarkTheme: { colors: { background: '#0f1113' }, radius: '0.375rem' }
}))

import { WorkspacePptxViewer } from './WorkspacePptxViewer'

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  await i18n.changeLanguage('en')
  document.documentElement.dataset.theme = 'light'
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })
  container.remove()
  delete document.documentElement.dataset.theme
  Object.defineProperty(window, 'workwise', { configurable: true, value: undefined })
  vi.clearAllMocks()
})

const settle = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

function findButtonByText(text: string): HTMLButtonElement {
  const btn = [...container.querySelectorAll('button')].find((el) =>
    el.textContent?.toLowerCase().includes(text.toLowerCase())
  )
  if (!btn) throw new Error(`Button containing "${text}" not found`)
  return btn
}

describe('WorkspacePptxViewer live mode switching', () => {
  it('preserves the live PptxViewerInstance and slide position across preview <-> edit toggles', async () => {
    const slides = [
      { id: 's1', elements: [] },
      { id: 's2', elements: [] },
      { id: 's3', elements: [] }
    ]
    let currentSlide = 0
    let onSlideChangeCb: ((index: number) => void) | undefined
    let onDirtyChangeCb: ((dirty: boolean) => void) | undefined
    let isDirtyFlag = false

    const viewer = {
      setTheme: vi.fn(),
      setLocale: vi.fn(),
      setEditable: vi.fn(),
      setReadOnly: vi.fn(),
      setShowToolbar: vi.fn(),
      setPanelVisible: vi.fn(),
      getSlides: vi.fn(() => slides),
      getSlideCount: vi.fn(() => slides.length),
      getActiveSlide: vi.fn(() => slides[currentSlide]),
      getCurrentSlide: vi.fn(() => currentSlide),
      goToSlide: vi.fn((idx: number) => {
        currentSlide = idx
        onSlideChangeCb?.(idx)
      }),
      save: vi.fn().mockResolvedValue(new Uint8Array([0x50, 0x4b, 0x03, 0x04])),
      isDirty: vi.fn(() => isDirtyFlag),
      destroy: vi.fn()
    }

    createPptxViewerMock.mockImplementation((_host, options) => {
      onSlideChangeCb = options.onSlideChange
      onDirtyChangeCb = options.onDirtyChange
      queueMicrotask(() => options.onLoad?.({ slideCount: slides.length, canvasSize: { width: 1280, height: 720 } }))
      return viewer
    })

    const saveWorkspacePptx = vi.fn().mockResolvedValue({ ok: true, sha256: 'b'.repeat(64) })
    Object.defineProperty(window, 'workwise', {
      configurable: true,
      value: {
        readWorkspacePptx: vi.fn().mockResolvedValue({
          ok: true,
          bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
          sha256: 'a'.repeat(64)
        }),
        saveWorkspacePptx
      }
    })

    await act(async () => {
      root.render(
        createElement(WorkspacePptxViewer, {
          workspaceRoot: '/tmp/ws',
          path: 'briefing.pptx',
          displayName: 'briefing.pptx'
        })
      )
    })
    await settle()

    expect(createPptxViewerMock).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain('1 / 3')

    // Advance to slide 2
    await act(async () => {
      const nextBtn = container.querySelector<HTMLButtonElement>('button[aria-label*="Next"], button[title*="Next"]')
      nextBtn?.click()
    })
    await settle()
    expect(currentSlide).toBe(1)
    expect(container.textContent).toContain('2 / 3')

    // Toggle preview -> edit: must NOT destroy/recreate viewer or show loading overlay
    await act(async () => {
      findButtonByText('Edit').click()
    })
    await settle()

    expect(createPptxViewerMock).toHaveBeenCalledTimes(1)
    expect(viewer.destroy).not.toHaveBeenCalled()
    expect(viewer.setEditable).toHaveBeenCalledWith(true)
    expect(viewer.setReadOnly).toHaveBeenCalledWith(false)
    expect(viewer.setShowToolbar).toHaveBeenCalledWith(true)
    expect(container.textContent).toContain('2 / 3')

    // Mark dirty, then click Done Editing: should save first and switch back without recreating viewer
    await act(async () => {
      isDirtyFlag = true
      onDirtyChangeCb?.(true)
    })
    await settle()

    viewer.save.mockImplementation(async () => {
      isDirtyFlag = false
      return new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x01])
    })

    await act(async () => {
      findButtonByText('Preview mode').click()
    })
    await settle()

    expect(saveWorkspacePptx).toHaveBeenCalledTimes(1)
    expect(createPptxViewerMock).toHaveBeenCalledTimes(1)
    expect(viewer.destroy).not.toHaveBeenCalled()
    expect(viewer.setEditable).toHaveBeenLastCalledWith(false)
    expect(viewer.setReadOnly).toHaveBeenLastCalledWith(true)
    expect(viewer.setShowToolbar).toHaveBeenLastCalledWith(false)
    expect(container.textContent).toContain('2 / 3')
  })
})
