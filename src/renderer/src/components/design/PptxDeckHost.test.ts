// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { PDFDocument } from 'pdf-lib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PptxSlide, PptxViewerInstance } from 'pptx-vanilla-viewer'

const { createPptxViewerMock, renderToCanvasMock, exportSlideToSvgMock } = vi.hoisted(() => ({
  createPptxViewerMock: vi.fn(),
  renderToCanvasMock: vi.fn(),
  exportSlideToSvgMock: vi.fn(() => '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"/>')
}))

vi.mock('pptx-vanilla-viewer', () => ({
  createPptxViewer: createPptxViewerMock,
  renderToCanvas: renderToCanvasMock,
  exportSlideToSvg: exportSlideToSvgMock,
  vermilionLightTheme: { colors: { background: '#fbfaf7' }, radius: '0.375rem' },
  vermilionDarkTheme: { colors: { background: '#0f1113' }, radius: '0.375rem' }
}))

import { PptxDeckHost, exportViewerPdfViaBridge } from './PptxDeckHost'

const ONE_PIXEL_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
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

function makeMockSlides(): PptxSlide[] {
  return [
    { id: 'slide-1', backgroundColor: '#FFFFFF', elements: [] } as unknown as PptxSlide,
    { id: 'slide-2', backgroundColor: '#F8FAFC', elements: [] } as unknown as PptxSlide,
    { id: 'slide-hidden', hidden: true, backgroundColor: '#EEEEEE', elements: [] } as unknown as PptxSlide
  ]
}

describe('PptxDeckHost exportViewerPdfViaBridge', () => {
  it('generates a multi-page PDF via pdf-lib without ever mutating URL.createObjectURL or HTMLAnchorElement.prototype.click', async () => {
    const slides = makeMockSlides()
    let activeSlide = 1

    const origCreateObjectURL = URL.createObjectURL
    const origAnchorClick = HTMLAnchorElement.prototype.click

    const createObjectUrlDescriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
    const anchorClickDescriptor = Object.getOwnPropertyDescriptor(HTMLAnchorElement.prototype, 'click')

    // Track any attempt to assign/mutate these global properties
    let createObjectUrlMutated = false
    let anchorClickMutated = false

    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      get: () => origCreateObjectURL,
      set: () => {
        createObjectUrlMutated = true
      }
    })
    Object.defineProperty(HTMLAnchorElement.prototype, 'click', {
      configurable: true,
      get: () => origAnchorClick,
      set: () => {
        anchorClickMutated = true
      }
    })

    try {
      const hostEl = document.createElement('div')
      const stageEl = document.createElement('div')
      stageEl.className = 'pptxv-stage'
      stageEl.setAttribute('aria-roledescription', 'slide')
      hostEl.append(stageEl)
      document.body.append(hostEl)

      renderToCanvasMock.mockResolvedValue({
        toDataURL: () => ONE_PIXEL_PNG_DATA_URL
      })

      let exportedBytes: Uint8Array | null = null
      const pickDesignExportPath = vi.fn().mockResolvedValue({ ok: true, path: '/tmp/deck.pdf' })
      const exportDesignPdfBytes = vi.fn().mockImplementation(async (payload: { bytes: Uint8Array; outputPath?: string }) => {
        exportedBytes = payload.bytes
        return { ok: true, path: payload.outputPath }
      })
      Object.defineProperty(window, 'workwise', {
        configurable: true,
        value: { pickDesignExportPath, exportDesignPdfBytes }
      })

      const viewer = {
        getSlides: vi.fn(() => slides),
        getActiveSlide: vi.fn(() => slides[activeSlide]),
        getCurrentSlide: vi.fn(() => activeSlide),
        goToSlide: vi.fn((idx: number) => {
          activeSlide = idx
        }),
        exportPdf: vi.fn()
      } as unknown as PptxViewerInstance

      const result = await exportViewerPdfViaBridge(viewer, 'Engineering-Brief.pptx', {
        hostEl,
        canvasSize: { width: 1280, height: 720 }
      })

      hostEl.remove()

      expect(result).toEqual({ ok: true, path: '/tmp/deck.pdf' })
      expect(createObjectUrlMutated).toBe(false)
      expect(anchorClickMutated).toBe(false)
      expect(URL.createObjectURL).toBe(origCreateObjectURL)
      expect(HTMLAnchorElement.prototype.click).toBe(origAnchorClick)
      expect(viewer.exportPdf).not.toHaveBeenCalled()
      expect(activeSlide).toBe(1) // Restored initial active slide after export

      expect(exportedBytes).not.toBeNull()
      // Verify output is a genuine PDF with 2 visible slides (hidden slide skipped)
      const header = new TextDecoder().decode(exportedBytes!.subarray(0, 5))
      expect(header).toBe('%PDF-')
      const parsedPdf = await PDFDocument.load(exportedBytes!)
      expect(parsedPdf.getPageCount()).toBe(2)
      const firstPage = parsedPdf.getPage(0)
      expect(Math.round(firstPage.getWidth())).toBe(960) // 1280 * 72 / 96
      expect(Math.round(firstPage.getHeight())).toBe(540) // 720 * 72 / 96
    } finally {
      if (createObjectUrlDescriptor) {
        Object.defineProperty(URL, 'createObjectURL', createObjectUrlDescriptor)
      }
      if (anchorClickDescriptor) {
        Object.defineProperty(HTMLAnchorElement.prototype, 'click', anchorClickDescriptor)
      }
    }
  })

  it('uses native viewer exportPdfBytes when exposed and respects save dialog cancellation', async () => {
    const pickDesignExportPath = vi.fn().mockResolvedValue({ ok: false, canceled: true })
    const exportDesignPdfBytes = vi.fn()
    Object.defineProperty(window, 'workwise', {
      configurable: true,
      value: { pickDesignExportPath, exportDesignPdfBytes }
    })

    const nativeBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37])
    const viewer = {
      exportPdfBytes: vi.fn().mockResolvedValue(nativeBytes)
    } as unknown as PptxViewerInstance

    const canceled = await exportViewerPdfViaBridge(viewer, 'Deck.pptx')
    expect(canceled).toEqual({ ok: false, canceled: true, message: undefined })
    expect(exportDesignPdfBytes).not.toHaveBeenCalled()

    pickDesignExportPath.mockResolvedValue({ ok: true, path: '/tmp/native.pdf' })
    exportDesignPdfBytes.mockResolvedValue({ ok: true, path: '/tmp/native.pdf' })
    const ok = await exportViewerPdfViaBridge(viewer, 'Deck.pptx')
    expect(ok).toEqual({ ok: true, path: '/tmp/native.pdf' })
    expect(exportDesignPdfBytes).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Deck.pdf',
        outputPath: '/tmp/native.pdf',
        bytes: nativeBytes
      })
    )
  })
})

describe('PptxDeckHost live instance preservation', () => {
  it('toggles editable, toolbar, and panels in-place without destroying or recreating the viewer', async () => {
    const viewer = {
      setTheme: vi.fn(),
      setLocale: vi.fn(),
      setEditable: vi.fn(),
      setReadOnly: vi.fn(),
      setShowToolbar: vi.fn(),
      setPanelVisible: vi.fn(),
      getSlides: vi.fn(() => makeMockSlides()),
      getActiveSlide: vi.fn(() => makeMockSlides()[0]),
      getCurrentSlide: vi.fn(() => 0),
      isDirty: vi.fn(() => false),
      destroy: vi.fn()
    }
    createPptxViewerMock.mockImplementation((_host, options) => {
      queueMicrotask(() => options.onLoad?.({ slideCount: 2, canvasSize: { width: 1280, height: 720 } }))
      return viewer
    })

    const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04])
    const onPersistBytes = vi.fn().mockResolvedValue(true)

    await act(async () => {
      root.render(
        createElement(PptxDeckHost, {
          sourceBytes: bytes,
          sourceVersion: 1,
          fileName: 'Demo.pptx',
          locale: 'en',
          editable: false,
          showToolbar: false,
          showThumbnails: true,
          showInspector: false,
          slidesPaneOpen: true,
          inspectorOpen: false,
          onPersistBytes
        })
      )
    })
    await settle()

    expect(createPptxViewerMock).toHaveBeenCalledTimes(1)
    expect(viewer.destroy).not.toHaveBeenCalled()

    // Switch to edit mode with toolbar & inspector open
    await act(async () => {
      root.render(
        createElement(PptxDeckHost, {
          sourceBytes: bytes,
          sourceVersion: 1,
          fileName: 'Demo.pptx',
          locale: 'en',
          editable: true,
          showToolbar: true,
          showThumbnails: true,
          showInspector: true,
          slidesPaneOpen: true,
          inspectorOpen: true,
          onPersistBytes
        })
      )
    })
    await settle()

    expect(createPptxViewerMock).toHaveBeenCalledTimes(1)
    expect(viewer.destroy).not.toHaveBeenCalled()
    expect(viewer.setEditable).toHaveBeenCalledWith(true)
    expect(viewer.setReadOnly).toHaveBeenCalledWith(false)
    expect(viewer.setShowToolbar).toHaveBeenCalledWith(true)
    expect(viewer.setPanelVisible).toHaveBeenCalledWith('inspector', true)

    // Switch back to preview mode
    await act(async () => {
      root.render(
        createElement(PptxDeckHost, {
          sourceBytes: bytes,
          sourceVersion: 1,
          fileName: 'Demo.pptx',
          locale: 'en',
          editable: false,
          showToolbar: false,
          showThumbnails: true,
          showInspector: false,
          slidesPaneOpen: true,
          inspectorOpen: false,
          onPersistBytes
        })
      )
    })
    await settle()

    expect(createPptxViewerMock).toHaveBeenCalledTimes(1)
    expect(viewer.destroy).not.toHaveBeenCalled()
    expect(viewer.setEditable).toHaveBeenLastCalledWith(false)
    expect(viewer.setReadOnly).toHaveBeenLastCalledWith(true)
    expect(viewer.setShowToolbar).toHaveBeenLastCalledWith(false)
    expect(viewer.setPanelVisible).toHaveBeenLastCalledWith('inspector', false)
  })
})
