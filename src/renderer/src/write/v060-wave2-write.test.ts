import { afterEach, describe, expect, it, vi } from 'vitest'
import { composeWritePrompt, parseWritePromptForDisplay } from './quoted-selection'
import { filterWriteSlashCommands, WRITE_SLASH_COMMANDS } from './slash-commands'
import { readStoredPreviewMode, WRITE_PREVIEW_MODE_KEY } from './write-workspace-store-helpers'
import { useWriteWorkspaceStore } from './write-workspace-store'
import { useSddDraftStore } from '../sdd/sdd-draft-store'

afterEach(() => {
  useWriteWorkspaceStore.getState().resetWorkspace()
  useSddDraftStore.getState().clearActiveDraft()
  vi.unstubAllGlobals()
})

describe('v0.6.0 Wave 2 writing and SDD hardening', () => {
  it('parses write prompt quotes even when RailWise knowledge-base results precede them', () => {
    const prompt = composeWritePrompt(
      '请帮我润色这段总结',
      [{
        id: 'q1',
        text: '这是被引用的原文内容',
        sourceTitle: 'report.md',
        sourceFilePath: '/tmp/ws/report.md',
        lineStart: 10,
        lineEnd: 12,
        charCount: 10,
        createdAt: '2026-12-05T00:00:00.000Z'
      }],
      { workspaceRoot: '/tmp/ws', activeFilePath: '/tmp/ws/report.md' },
      {
        source: 'api',
        keywords: ['监测'],
        totalEntries: 12,
        snippets: [{ title: '沉降监测规范', url: 'https://example.com/norm', text: '限值要求...', score: 0.9, source: 'railwise-api' }]
      }
    )

    const parsed = parseWritePromptForDisplay(prompt)
    expect(parsed).not.toBeNull()
    expect(parsed?.userInput).toBe('请帮我润色这段总结')
    expect(parsed?.quotes).toHaveLength(1)
    expect(parsed?.quotes[0]?.text).toBe('这是被引用的原文内容')
  })

  it('provides and filters bilingual Slash commands', () => {
    expect(WRITE_SLASH_COMMANDS.length).toBeGreaterThanOrEqual(10)
    expect(filterWriteSlashCommands('mermaid').some((item) => item.id === 'mermaid')).toBe(true)
    expect(filterWriteSlashCommands('表格').some((item) => item.id === 'table')).toBe(true)
    expect(filterWriteSlashCommands('h2')[0]?.id).toBe('h2')
  })

  it('defaults preview mode to live, migrates legacy rich/split/preview modes to live, and preserves source toggle', () => {
    const map = new Map<string, string>()
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => map.get(k) ?? null,
        setItem: (k: string, v: string) => { map.set(k, v) },
        removeItem: (k: string) => { map.delete(k) }
      }
    })
    expect(readStoredPreviewMode()).toBe('live')
    map.set(WRITE_PREVIEW_MODE_KEY, 'rich')
    expect(readStoredPreviewMode()).toBe('live')
    map.set(WRITE_PREVIEW_MODE_KEY, 'split')
    expect(readStoredPreviewMode()).toBe('live')
    map.set(WRITE_PREVIEW_MODE_KEY, 'preview')
    expect(readStoredPreviewMode()).toBe('live')
    map.set(WRITE_PREVIEW_MODE_KEY, 'source')
    expect(readStoredPreviewMode()).toBe('source')
  })

  it('refuses disk overwrite when saveStatus is error or conflict is active, and flushes kept draft', async () => {
    const writeDocumentChecked = vi.fn(async ({ path, content }) => ({
      ok: true as const,
      snapshot: { path, content, revision: { fingerprint: 'saved-draft', size: content.length, modifiedAt: 3 } }
    }))
    vi.stubGlobal('window', { workwise: { writeDocumentChecked } })

    const externalRev = { fingerprint: 'ext-1', size: 8, modifiedAt: 2 }
    useWriteWorkspaceStore.setState({
      activeFilePath: '/tmp/ws/doc.md',
      activeFileKind: 'text',
      fileContent: 'my kept draft',
      saveStatus: 'error',
      documentConflict: {
        path: '/tmp/ws/doc.md',
        expectedRevision: { fingerprint: 'base', size: 4, modifiedAt: 1 },
        currentRevision: externalRev,
        currentContent: 'external',
        attemptedContent: 'my kept draft'
      }
    })

    // Watch event must not clobber conflicted/errored draft
    expect(await useWriteWorkspaceStore.getState().syncActiveFileFromDisk('/tmp/ws', {
      content: 'external',
      animate: false
    })).toBe(false)
    expect(useWriteWorkspaceStore.getState().fileContent).toBe('my kept draft')

    // User chooses "keep draft": baseline updates and flushSave writes it cleanly
    useWriteWorkspaceStore.getState().acceptDraftOverConflict()
    expect(useWriteWorkspaceStore.getState().documentConflict).toBeNull()
    expect(useWriteWorkspaceStore.getState().saveStatus).toBe('dirty')
    expect(await useWriteWorkspaceStore.getState().flushSave('/tmp/ws')).toBe(true)
    expect(writeDocumentChecked).toHaveBeenCalledWith(expect.objectContaining({
      content: 'my kept draft',
      expectedRevision: externalRev
    }))
  })

  it('preserves concurrent SDD typing when an earlier save completes', () => {
    useSddDraftStore.getState().setActiveDraft({
      id: 'draft-1',
      workspaceRoot: '/tmp/ws',
      relativePath: '.railwise/sdd/draft-1/requirements.md',
      absolutePath: '/tmp/ws/.railwise/sdd/draft-1/requirements.md',
      createdAt: '2026-12-05T00:00:00.000Z',
      updatedAt: '2026-12-05T00:00:00.000Z'
    }, 'version 1')
    // User types version 2 while version 1 save is in flight
    useSddDraftStore.getState().setContent('version 2')
    // Earlier save of version 1 finishes
    useSddDraftStore.getState().markSaved('version 1')
    const state = useSddDraftStore.getState()
    expect(state.content).toBe('version 2')
    expect(state.saveStatus).toBe('dirty')
  })
})
