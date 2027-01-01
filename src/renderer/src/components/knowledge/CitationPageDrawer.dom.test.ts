// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LocalKnowledgeDoc } from '@shared/local-knowledge'
import i18n from '../../i18n'
import { CitationPageDrawer } from './CitationPageDrawer'

let container: HTMLDivElement
let root: Root

const SAMPLE_PDF_DOC: LocalKnowledgeDoc = {
  id: 'lk_pdf_01',
  sha256: 'abc1234567890',
  layer: 'local_personal',
  title: '宁波市鄞州区轨道交通保护区监测实施细则',
  sourcePath: '/tmp/yinzhou_metro.pdf',
  format: 'pdf',
  authorityTier: 'district',
  standardCode: 'YZ-JS-2026',
  regionTag: '宁波市鄞州区',
  pageCount: 5,
  chunkCount: 12,
  fileSize: 2_450_000,
  indexedAt: '2026-12-29T10:00:00Z',
  updatedAt: '2026-12-29T10:00:00Z',
  warnings: []
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  await i18n.changeLanguage('zh')
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
    clear: () => storage.clear()
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  if (root) await act(async () => root.unmount())
  container?.remove()
})

describe('CitationPageDrawer (v0.7.4)', () => {
  it('renders PDF page PNG, turns pages, zooms, opens closedby=any lightbox, switches to highlighted text chunks, edits metadata, and handles insert/ask/delete', async () => {
    const getLocalKnowledgePageImage = vi.fn(async ({ pageNumber, scale }: { docId: string; pageNumber: number; scale?: number }) => ({
      ok: true,
      docId: SAMPLE_PDF_DOC.id,
      pageNumber,
      pageCount: SAMPLE_PDF_DOC.pageCount,
      width: Math.round(595 * (scale ?? 1.5)),
      height: Math.round(842 * (scale ?? 1.5)),
      scale: scale ?? 1.5,
      cached: pageNumber === 2,
      dataUrl: `data:image/png;base64,PAGE_${pageNumber}_${scale ?? 1.5}`
    }))

    const getLocalKnowledgeDocChunks = vi.fn(async ({ pageNumber }: { docId: string; pageNumber?: number }) => ({
      doc: SAMPLE_PDF_DOC,
      chunks: [
        {
          id: `chk_${pageNumber ?? 1}`,
          docId: SAMPLE_PDF_DOC.id,
          chunkIndex: 0,
          pageNumber: pageNumber ?? 1,
          headingPath: ['第3章 沉降控制指标'],
          content: '鄞州区地铁盾构区间累计沉降控制值为 8 mm，日变化速率不得超过 1.5 mm/d。',
          charOffset: 0
        }
      ]
    }))

    const updateLocalKnowledgeDocMeta = vi.fn(async (payload: { docId: string; authorityTier?: 'district' | 'municipal' | 'provincial' | 'national' | 'internal'; regionTag?: string | null; standardCode?: string | null }) => ({
      ...SAMPLE_PDF_DOC,
      authorityTier: payload.authorityTier ?? SAMPLE_PDF_DOC.authorityTier,
      regionTag: payload.regionTag ?? undefined,
      standardCode: payload.standardCode ?? undefined
    }))

    vi.stubGlobal('workwise', {
      getLocalKnowledgePageImage,
      getLocalKnowledgeDocChunks,
      updateLocalKnowledgeDocMeta
    })

    const onClose = vi.fn()
    const onDocUpdated = vi.fn()
    const onDeleteDoc = vi.fn(async () => undefined)
    const onAsk = vi.fn()
    const onInsertToWrite = vi.fn()

    await act(async () => {
      root.render(
        createElement(CitationPageDrawer, {
          doc: SAMPLE_PDF_DOC,
          initialPage: 2,
          highlightQuery: '累计沉降',
          onClose,
          onDocUpdated,
          onDeleteDoc,
          onAsk,
          onInsertToWrite
        })
      )
    })

    // Loads page 2 PNG by default
    expect(getLocalKnowledgePageImage).toHaveBeenCalledWith({
      docId: 'lk_pdf_01',
      pageNumber: 2,
      scale: 1.5
    })
    const img = container.querySelector<HTMLImageElement>('[data-testid="citation-page-png"]')
    expect(img).not.toBeNull()
    expect(img?.src).toContain('PAGE_2_1.5')

    // Turn to next page -> requests page 3
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="citation-next-page-btn"]')?.click()
    })
    expect(getLocalKnowledgePageImage).toHaveBeenLastCalledWith({
      docId: 'lk_pdf_01',
      pageNumber: 3,
      scale: 1.5
    })

    // Zoom in -> requests scale 2
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="citation-zoom-in-btn"]')?.click()
    })
    expect(getLocalKnowledgePageImage).toHaveBeenLastCalledWith({
      docId: 'lk_pdf_01',
      pageNumber: 3,
      scale: 2
    })

    // Native <dialog closedby="any"> lightbox exists and opens via trigger
    const lightbox = container.querySelector<HTMLDialogElement>('[data-testid="citation-lightbox-dialog"]')
    expect(lightbox).not.toBeNull()
    expect(lightbox?.getAttribute('closedby')).toBe('any')
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="citation-open-lightbox-btn"]')?.click()
    })
    expect(lightbox?.hasAttribute('open')).toBe(true)

    // Switch to text chunks mode -> renders highlighted snippet
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="citation-mode-text"]')?.click()
    })
    const textView = container.querySelector('[data-testid="citation-text-chunks-view"]')
    expect(textView).not.toBeNull()
    expect(textView?.textContent).toContain('8 mm')
    expect(container.querySelector('[data-testid="citation-chunk-highlight"]')?.textContent).toBe('累计沉降')

    // Inline edit authority tier & save
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="citation-drawer-edit-meta-btn"]')?.click()
    })
    const tierSelect = container.querySelector<HTMLSelectElement>('[data-testid="citation-meta-tier-select"]')
    expect(tierSelect).not.toBeNull()
    await act(async () => {
      if (tierSelect) {
        tierSelect.value = 'municipal'
        tierSelect.dispatchEvent(new Event('change', { bubbles: true }))
      }
    })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="citation-meta-save-btn"]')?.click()
    })
    expect(updateLocalKnowledgeDocMeta).toHaveBeenCalledWith(
      expect.objectContaining({ docId: 'lk_pdf_01', authorityTier: 'municipal' })
    )
    expect(onDocUpdated).toHaveBeenCalledTimes(1)

    // Insert to Write & Ask sidebar
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="citation-drawer-insert-btn"]')?.click()
    })
    expect(onInsertToWrite).toHaveBeenCalledTimes(1)
    expect(onInsertToWrite.mock.calls[0]?.[0]).toContain('本地资料引用')

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="citation-drawer-ask-btn"]')?.click()
    })
    expect(onAsk).toHaveBeenCalledTimes(1)

    // Two-step safe delete
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="citation-drawer-delete-btn"]')?.click()
    })
    expect(onDeleteDoc).not.toHaveBeenCalled()
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="citation-drawer-confirm-delete-btn"]')?.click()
    })
    expect(onDeleteDoc).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
