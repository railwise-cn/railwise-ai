// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { useWriteWorkspaceStore } from '../../write/write-workspace-store'
import {
  hydratePreviewMermaidDiagrams,
  resolveResilientCommentSelection,
  WriteWorkspaceView
} from './WriteWorkspaceView'

vi.mock('../../store/chat-store', () => ({
  useChatStore: (selector: (state: unknown) => unknown) => selector({
    ensureWriteThreadForWorkspace: vi.fn(),
    runtimeConnection: 'idle'
  })
}))
vi.mock('../../agent/runtime-client', () => ({
  rendererRuntimeClient: {
    getSettings: vi.fn(async () => ({
      write: { exportTemplates: [], defaultExportTemplateId: 'builtin-engineering-scheme' }
    })),
    setSettings: vi.fn(async () => undefined)
  }
}))
vi.mock('../engineering/SurveyDraftEditorNotice', () => ({ SurveyDraftEditorNotice: () => null }))
vi.mock('./WriteWorkspaceDocumentPane', () => ({ WriteWorkspaceDocumentPane: () => null }))
vi.mock('./WriteDocumentTabs', () => ({ WriteDocumentTabs: () => null }))
vi.mock('./WriteDocumentSearchPanel', () => ({ WriteDocumentSearchPanel: () => null }))
vi.mock('./WriteDocumentAiActions', () => ({ WriteDocumentAiActions: () => null }))
vi.mock('./WriteRelocateDocumentDialog', () => ({ WriteRelocateDocumentDialog: () => null }))
vi.mock('./WriteInlineAgent', () => ({ WriteInlineAgent: () => null }))
vi.mock('./WriteAgnesImageDialog', () => ({ WriteAgnesImageDialog: () => null }))
vi.mock('./WriteWorkspaceEmptyState', () => ({ WriteWorkspaceEmptyState: () => null }))

const mermaidRenderMock = vi.hoisted(() => vi.fn(async () => ({
  svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40"><text x="4" y="20">A to B</text></svg>'
})))
vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    render: mermaidRenderMock
  }
}))

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  await i18n.changeLanguage('zh')
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  mermaidRenderMock.mockClear()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

describe('WriteWorkspaceView CUA testids, PDF template routing, resilient comments & Mermaid preview', () => {
  it('stamps stable CUA data-testid attributes, omits the 4-mode developer bar, and exposes close & source toggle', async () => {
    const closeFile = vi.fn(async () => true)
    useWriteWorkspaceStore.setState({
      ...useWriteWorkspaceStore.getInitialState(),
      workspaceRoot: '/tmp/write-cua',
      rootDirectory: '/tmp/write-cua',
      activeFilePath: null,
      activeFileKind: null,
      loadWriteSettings: vi.fn(async () => undefined),
      flushSave: vi.fn(async () => true),
      closeFile
    }, true)

    await act(async () => root.render(createElement(WriteWorkspaceView, {
      leftSidebarCollapsed: false,
      onToggleLeftSidebar: vi.fn(),
      input: '',
      setInput: vi.fn()
    })))

    // Prime toolbar no longer shows the 4-mode segmented bar (live/split/source/preview)
    expect(container.querySelector('[data-testid="write-mode-live"]')).toBeNull()
    expect(container.querySelector('[data-testid="write-mode-split"]')).toBeNull()
    expect(container.querySelector('[data-testid="write-mode-source"]')).toBeNull()
    expect(container.querySelector('[data-testid="write-mode-preview"]')).toBeNull()
    expect(container.querySelector('[data-testid="write-close-file-btn"]')).toBeNull()
    expect(container.querySelector('[data-testid="write-save-btn"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="write-ai-toggle"]')).not.toBeNull()

    const exportBtn = container.querySelector<HTMLButtonElement>('[data-testid="write-export-btn"]')!
    expect(exportBtn.disabled).toBe(true)
    expect(exportBtn.title).toContain('请先打开或新建文档后再导出')

    // With an open document: close button appears in header, and More menu toggles Markdown source
    await act(async () => {
      useWriteWorkspaceStore.setState({
        activeFilePath: '/tmp/write-cua/draft.md',
        activeFileKind: 'text',
        fileContent: '# 草稿\n\n正文',
        previewMode: 'live'
      })
    })
    const closeBtn = container.querySelector<HTMLButtonElement>('[data-testid="write-close-file-btn"]')!
    expect(closeBtn).not.toBeNull()
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="write-more-menu-btn"]')!.click())
    const toggleSourceBtn = container.querySelector<HTMLButtonElement>('[data-testid="write-toggle-source-btn"]')!
    expect(toggleSourceBtn.textContent).toContain('查看 Markdown 源码')
    await act(async () => toggleSourceBtn.click())
    expect(useWriteWorkspaceStore.getState().previewMode).toBe('source')

    const exitSourceBtn = container.querySelector<HTMLButtonElement>('[data-testid="write-exit-source-btn"]')!
    expect(exitSourceBtn).not.toBeNull()
    await act(async () => exitSourceBtn.click())
    expect(useWriteWorkspaceStore.getState().previewMode).toBe('live')

    await act(async () => closeBtn.click())
    expect(closeFile).toHaveBeenCalledWith('/tmp/write-cua', '/tmp/write-cua/draft.md')
  })

  it('routes PDF export through WriteExportDialog so PDF honors the active export template', async () => {
    const exportWriteDocument = vi.fn(async () => ({
      ok: true,
      path: '/tmp/write-cua/scheme.pdf',
      format: 'pdf' as const,
      exportedAt: '2026-12-01T00:00:00Z'
    }))
    Object.defineProperty(window, 'workwise', {
      configurable: true,
      value: { exportWriteDocument }
    })
    useWriteWorkspaceStore.setState({
      ...useWriteWorkspaceStore.getInitialState(),
      workspaceRoot: '/tmp/write-cua',
      rootDirectory: '/tmp/write-cua',
      activeFilePath: '/tmp/write-cua/scheme.md',
      activeFileKind: 'text',
      fileContent: '# 监测方案\n\n正文',
      loadWriteSettings: vi.fn(async () => undefined),
      flushSave: vi.fn(async () => true)
    }, true)

    await act(async () => root.render(createElement(WriteWorkspaceView, {
      leftSidebarCollapsed: false,
      onToggleLeftSidebar: vi.fn(),
      input: '',
      setInput: vi.fn()
    })))

    const exportBtn = container.querySelector<HTMLButtonElement>('[data-testid="write-export-btn"]')!
    expect(exportBtn.disabled).toBe(false)
    await act(async () => exportBtn.click())

    const pdfMenuItem = [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find((item) => item.textContent?.toLowerCase().includes('pdf'))!
    await act(async () => pdfMenuItem.click())

    // WriteExportDialog opens for PDF format; toggle TOC off and verify featureOverride + pdfEngine flow through to IPC
    const tocToggle = container.querySelector<HTMLInputElement>('[data-testid="write-export-toggle-toc"]')!
    expect(tocToggle.checked).toBe(true)
    await act(async () => tocToggle.click())
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="write-export-confirm-btn"]')!.click())

    expect(exportWriteDocument).toHaveBeenCalledWith(expect.objectContaining({
      format: 'pdf',
      templateId: 'builtin-engineering-scheme',
      featureOverride: { includeToc: false },
      pdfEngine: 'pagedjs'
    }))
  })

  it('hydrates Mermaid diagrams cleanly in Split/Preview panes and marks data-mermaid-rendered="true"', async () => {
    const pane = document.createElement('div')
    pane.innerHTML = `<div class="write-mermaid" data-write-mermaid="${encodeURIComponent('flowchart LR\nA-->B')}"><pre>flowchart LR\nA--&gt;B</pre></div>`
    await hydratePreviewMermaidDiagrams(pane)

    const host = pane.querySelector<HTMLElement>('.write-mermaid')!
    expect(mermaidRenderMock).toHaveBeenCalledOnce()
    expect(host.dataset.mermaidRendered).toBe('true')
    expect(host.querySelector('svg')).not.toBeNull()
  })

  it('relocates shifted comment offsets via resolveResilientCommentSelection without matching deleted text', () => {
    const content = '# 标题\n\n新增的前导说明段落。\n\n保留的关键条款文本。'
    const comment = {
      id: 'c2',
      path: '/tmp/scheme.md',
      text: '核查条款',
      anchor: { from: 4, to: 14, text: '保留的关键条款文本。' },
      status: 'open' as const,
      createdAt: '',
      updatedAt: ''
    }
    const relocated = resolveResilientCommentSelection(content, '/tmp/scheme.md', comment)
    expect(relocated).not.toBeNull()
    expect(content.slice(relocated!.from, relocated!.to)).toBe('保留的关键条款文本。')

    const missing = resolveResilientCommentSelection('# 标题\n\n条款已被改写。', '/tmp/scheme.md', comment)
    expect(missing).toBeNull()
  })
})
