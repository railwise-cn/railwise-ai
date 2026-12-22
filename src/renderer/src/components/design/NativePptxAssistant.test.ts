// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import type { BrowserStorageLike } from '../../lib/browser-storage'
import {
  NativePptxAssistant,
  PPTX_ASSISTANT_HISTORY_STORAGE_KEY,
  PPTX_ASSISTANT_MAX_MESSAGES_PER_DECK,
  PPTX_ASSISTANT_MAX_TRACKED_DECKS,
  buildPptxAssistantHistoryKey,
  clearPptxAssistantHistory,
  loadPptxAssistantHistory,
  normalizePptxHistoryPath,
  readPptxAssistantHistoryStore,
  savePptxAssistantHistory
} from './NativePptxAssistant'

function createMemoryStorage(options?: { quotaChars?: number }): BrowserStorageLike & {
  dump: () => Map<string, string>
} {
  const data = new Map<string, string>()
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      if (options?.quotaChars !== undefined && value.length > options.quotaChars) {
        const err = new Error('QuotaExceededError')
        err.name = 'QuotaExceededError'
        throw err
      }
      data.set(key, value)
    },
    removeItem: (key) => {
      data.delete(key)
    },
    dump: () => data
  }
}

describe('NativePptxAssistant history persistence', () => {
  it('normalizes paths and persists/restores per-file history by workspace + filePath + documentId', () => {
    const storage = createMemoryStorage()
    expect(normalizePptxHistoryPath('C:\\Users\\Eng\\Deck\\\\')).toBe('c:/Users/Eng/Deck')

    const keyA = buildPptxAssistantHistoryKey({
      workspaceRoot: '/ws/rail/',
      documentId: 'doc_a',
      filePath: '/ws/rail/reports/brief.pptx'
    })
    const keyB = buildPptxAssistantHistoryKey({
      workspaceRoot: '/ws/rail',
      documentId: 'doc_a',
      filePath: 'reports\\brief.pptx'
    })
    expect(keyA).toBe(keyB)

    savePptxAssistantHistory(
      { workspaceRoot: '/ws/rail', documentId: 'doc_a', filePath: 'reports/brief.pptx' },
      [
        { role: 'user', text: 'Unify title font to Microsoft YaHei' },
        { role: 'assistant', text: 'Updated 3 titles to 28pt Microsoft YaHei' }
      ],
      storage
    )
    savePptxAssistantHistory(
      { workspaceRoot: '/ws/rail', documentId: 'doc_b', filePath: 'reports/review.pptx' },
      [{ role: 'user', text: 'Adjust chart colors' }],
      storage
    )

    expect(
      loadPptxAssistantHistory(
        { workspaceRoot: '/ws/rail', documentId: 'doc_a', filePath: 'reports/brief.pptx' },
        storage
      )
    ).toHaveLength(2)
    expect(
      loadPptxAssistantHistory(
        { workspaceRoot: '/ws/rail', documentId: 'doc_b', filePath: 'reports/review.pptx' },
        storage
      )
    ).toEqual([{ role: 'user', text: 'Adjust chart colors' }])
  })

  it('supports legacy flat-key compatibility and documentId/filePath fallback matching', () => {
    const storage = createMemoryStorage()
    storage.setItem(
      'workwise.design.pptxAssistantHistory:legacy_doc',
      JSON.stringify([{ role: 'user', text: 'Legacy prompt' }])
    )
    expect(
      loadPptxAssistantHistory(
        { workspaceRoot: '/ws/rail', documentId: 'legacy_doc', documentName: 'Old.pptx' },
        storage
      )
    ).toEqual([{ role: 'user', text: 'Legacy prompt' }])

    // Renamed file still resolves by documentId within same workspace
    savePptxAssistantHistory(
      { workspaceRoot: '/ws/rail', documentId: 'doc_rename', filePath: 'v1.pptx' },
      [{ role: 'user', text: 'Polish cover' }],
      storage
    )
    expect(
      loadPptxAssistantHistory(
        { workspaceRoot: '/ws/rail', documentId: 'doc_rename', filePath: 'v2-final.pptx' },
        storage
      )
    ).toEqual([{ role: 'user', text: 'Polish cover' }])

    // Re-imported file with new documentId still resolves by normalized filePath
    expect(
      loadPptxAssistantHistory(
        { workspaceRoot: '/ws/rail', documentId: 'doc_reimported', filePath: 'v1.pptx' },
        storage
      )
    ).toEqual([{ role: 'user', text: 'Polish cover' }])
  })

  it('enforces bounded deck LRU eviction, message limits, and QuotaExceededError recovery', () => {
    const storage = createMemoryStorage()
    for (let i = 0; i < PPTX_ASSISTANT_MAX_TRACKED_DECKS + 10; i += 1) {
      savePptxAssistantHistory(
        { workspaceRoot: '/ws', documentId: `doc_${i}`, filePath: `deck_${i}.pptx` },
        [{ role: 'user', text: `Edit deck ${i}` }],
        storage
      )
    }
    const store = readPptxAssistantHistoryStore(storage)
    expect(Object.keys(store.decks).length).toBeLessThanOrEqual(PPTX_ASSISTANT_MAX_TRACKED_DECKS)

    // Per-deck message cap
    const manyMessages = Array.from({ length: PPTX_ASSISTANT_MAX_MESSAGES_PER_DECK + 25 }, (_, i) => ({
      role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      text: `msg-${i}`
    }))
    savePptxAssistantHistory(
      { workspaceRoot: '/ws', documentId: 'doc_many', filePath: 'many.pptx' },
      manyMessages,
      storage
    )
    const loaded = loadPptxAssistantHistory(
      { workspaceRoot: '/ws', documentId: 'doc_many', filePath: 'many.pptx' },
      storage
    )
    expect(loaded).toHaveLength(PPTX_ASSISTANT_MAX_MESSAGES_PER_DECK)
    expect(loaded[0]?.text).toBe('msg-25')

    // QuotaExceededError progressive eviction keeps the newest deck intact
    const tightStorage = createMemoryStorage({ quotaChars: 650 })
    savePptxAssistantHistory(
      { workspaceRoot: '/ws', documentId: 'old_deck', filePath: 'old.pptx' },
      [{ role: 'user', text: 'A'.repeat(250) }],
      tightStorage
    )
    savePptxAssistantHistory(
      { workspaceRoot: '/ws', documentId: 'new_deck', filePath: 'new.pptx' },
      [{ role: 'user', text: 'B'.repeat(250) }],
      tightStorage
    )
    expect(
      loadPptxAssistantHistory(
        { workspaceRoot: '/ws', documentId: 'new_deck', filePath: 'new.pptx' },
        tightStorage
      )
    ).toEqual([{ role: 'user', text: 'B'.repeat(250) }])
    expect(tightStorage.getItem(PPTX_ASSISTANT_HISTORY_STORAGE_KEY)).toBeTruthy()
  })

  it('restores and clears persisted history inside the mounted NativePptxAssistant component', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    await i18n.changeLanguage('en')
    localStorage.clear()

    savePptxAssistantHistory(
      { workspaceRoot: '/tmp/ws', documentId: 'doc_ui', filePath: 'deck.pptx', documentName: 'deck.pptx' },
      [
        { role: 'user', text: 'Make headings crisp' },
        { role: 'assistant', text: 'Aligned 4 headings cleanly' }
      ]
    )

    const container = document.createElement('div')
    document.body.append(container)
    const root: Root = createRoot(container)
    try {
      await act(async () => {
        root.render(
          createElement(NativePptxAssistant, {
            documentId: 'doc_ui',
            documentName: 'deck.pptx',
            workspaceRoot: '/tmp/ws',
            filePath: 'deck.pptx',
            getSnapshot: vi.fn(),
            applyProposal: vi.fn(),
            onClose: vi.fn()
          })
        )
      })
      expect(container.textContent).toContain('Make headings crisp')
      expect(container.textContent).toContain('Aligned 4 headings cleanly')

      // Clear history button clears UI and persisted store
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-testid="pptx-ai-clear-history"]')?.click()
      })
      expect(container.textContent).not.toContain('Make headings crisp')
      expect(
        loadPptxAssistantHistory({
          workspaceRoot: '/tmp/ws',
          documentId: 'doc_ui',
          filePath: 'deck.pptx'
        })
      ).toEqual([])
    } finally {
      await act(async () => {
        root.unmount()
      })
      container.remove()
      clearPptxAssistantHistory({ workspaceRoot: '/tmp/ws', documentId: 'doc_ui', filePath: 'deck.pptx' })
    }
  })
})
