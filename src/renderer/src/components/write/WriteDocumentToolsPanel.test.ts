// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { WriteDocumentToolsPanel, migrateLegacyLocalReviewComments, replaceDocumentFrontmatter } from './WriteDocumentToolsPanel'
import { WriteAiReviewDialog } from './WriteAiReviewDialog'
import type { DocumentComment, DocumentSemantics } from '@shared/write-document'

let container: HTMLDivElement
let root: Root
const path = '/tmp/docs/test.md'
const frontmatter: DocumentSemantics = {
  frontmatter: { data: { title: 'Original' }, raw: 'title: Original', body: '# Body\n', startOffset: 0, endOffset: 28 },
  outgoing: [{ sourcePath: path, target: './missing.md', kind: 'markdown', line: 4, resolvedPath: '/tmp/docs/missing.md', status: 'broken' }],
  backlinks: [{ sourcePath: '/tmp/docs/parent.md', target: './test.md', kind: 'markdown', line: 2 }],
  relations: { nodes: [], edges: [], skippedFiles: 0, truncated: false }
}

function props(): ComponentProps<typeof WriteDocumentToolsPanel> {
  return {
    workspaceRoot: '/tmp/docs', path, content: '---\ntitle: Original\n---\n# Body\n',
    selection: { text: 'Body', charCount: 4, ranges: [{ from: 25, to: 29, text: 'Body', charCount: 4, startLine: 4, endLine: 4, startColumn: 3, endColumn: 6 }] },
    readOnly: false, saveRevision: 0, onChange: vi.fn(), onOpenFile: vi.fn(), onReviewComment: vi.fn(async () => undefined), aiEditBusy: false,
    onBeforeRestore: vi.fn(async () => ({ fingerprint: 'baseline', size: 4, modifiedAt: 1 })), onRestoreHistory: vi.fn(async () => true)
  }
}

function button(text: string): HTMLButtonElement {
  const result = [...container.querySelectorAll('button')].find((item) => item.textContent?.includes(text) || item.getAttribute('aria-label') === text)
  if (!result) throw new Error(`Missing button: ${text}`)
  return result
}
beforeEach(async () => {
  await i18n.changeLanguage('zh')
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks() })

describe('document workbench review tools', () => {
  it('validates frontmatter and leaves the body intact when properties are applied', async () => {
    const next = props()
    Object.defineProperty(window, 'workwise', { configurable: true, value: { getDocumentSemantics: vi.fn(async () => frontmatter) } })
    await act(async () => root.render(createElement(WriteDocumentToolsPanel, next)))
    await act(async () => button('属性').click())
    const textarea = container.querySelector('textarea')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'title: [bad]')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => button('应用属性').click())
    expect(next.onChange).not.toHaveBeenCalled()
    expect(container.textContent).toContain('title 字段必须是文本')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'title: Revised\ntags: [one]')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => button('应用属性').click())
    expect(next.onChange).toHaveBeenCalledWith('---\ntitle: Revised\ntags: [one]\n---\n# Body\n')
  })

  it('shows broken links and opens backlinks using the document action', async () => {
    const next = props()
    Object.defineProperty(window, 'workwise', { configurable: true, value: { getDocumentSemantics: vi.fn(async () => frontmatter) } })
    await act(async () => root.render(createElement(WriteDocumentToolsPanel, next)))
    await act(async () => button('链接与关系').click())
    expect(button('./missing.md').disabled).toBe(true)
    await act(async () => button('parent.md:2').click())
    expect(next.onOpenFile).toHaveBeenCalledWith('/tmp/docs/parent.md')
  })

  it('saves a selected-text comment only after the document baseline has been saved', async () => {
    const next = props()
    const create = vi.fn(async () => ({}))
    Object.defineProperty(window, 'workwise', { configurable: true, value: { listDocumentComments: vi.fn(async () => []), createDocumentComment: create } })
    await act(async () => root.render(createElement(WriteDocumentToolsPanel, next)))
    await act(async () => button('批注').click())
    const textarea = container.querySelector('textarea')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'Check source')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => button('保存批注').click())
    expect(next.onBeforeRestore).toHaveBeenCalledOnce()
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ text: 'Check source', anchor: { from: 25, to: 29, text: 'Body' } }))
    expect(next.onChange).not.toHaveBeenCalled()
  })

  it('shows AI diff without applying a change until Accept is clicked', async () => {
    const onApply = vi.fn(); const onClose = vi.fn()
    await act(async () => root.render(createElement(WriteAiReviewDialog, {
      edit: { workspaceRoot: '/tmp/docs', path, instruction: 'Polish', replacement: 'New\n', sourceContent: 'Old\n', scope: { kind: 'selection', from: 0, to: 4, text: 'Old\n', selectedText: 'Old\n', startLine: 1, startColumn: 1, endLine: 1, endColumn: 4 } },
      error: null, onApply, onClose
    })))
    expect(container.textContent).toContain('Old')
    expect(container.textContent).toContain('New')
    expect(onApply).not.toHaveBeenCalled()
    await act(async () => button('接受修改').click())
    expect(onApply).toHaveBeenCalledOnce()
  })

  it('requests a reviewed comment proposal, keeps the comment on failure and disables duplicate/read-only requests', async () => {
    const next = props()
    const item: DocumentComment = { id: 'comment-1', path, text: 'Make the report clearer.', anchor: { from: 25, to: 29, text: 'Body' }, status: 'open', createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z' }
    let reject: (reason: Error) => void = () => undefined
    next.onReviewComment = vi.fn(() => new Promise<void>((_resolve, rejectRequest) => { reject = rejectRequest }))
    const update = vi.fn()
    Object.defineProperty(window, 'workwise', { configurable: true, value: { listDocumentComments: vi.fn(async () => [item]), updateDocumentComment: update } })
    await act(async () => root.render(createElement(WriteDocumentToolsPanel, next)))
    await act(async () => button('批注').click())
    await act(async () => button('生成修改建议').click())
    expect(next.onReviewComment).toHaveBeenCalledExactlyOnceWith(item)
    expect(button('生成修改建议').disabled).toBe(true)
    expect(next.onChange).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
    await act(async () => reject(new Error('The comment anchor changed.')))
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('anchor changed')
    expect(container.textContent).toContain(item.text)
    expect(button('生成修改建议').disabled).toBe(false)
    await act(async () => root.render(createElement(WriteDocumentToolsPanel, { ...next, readOnly: true })))
    expect(button('生成修改建议').disabled).toBe(true)
    await act(async () => root.render(createElement(WriteDocumentToolsPanel, { ...next, aiEditBusy: true })))
    expect(button('生成修改建议').disabled).toBe(true)
  })

  it('does not close or add an old request error to a newly opened panel', async () => {
    const next = props()
    const item: DocumentComment = { id: 'c1', path, text: 'Synthetic comment.', anchor: { from: 25, to: 29, text: 'Body' }, status: 'open', createdAt: '', updatedAt: '' }
    let complete: () => void = () => undefined
    next.onReviewComment = vi.fn(() => new Promise<void>((resolve) => { complete = resolve }))
    Object.defineProperty(window, 'workwise', { configurable: true, value: { listDocumentComments: vi.fn(async () => [item]), getDocumentSemantics: vi.fn(async () => frontmatter) } })
    await act(async () => root.render(createElement(WriteDocumentToolsPanel, next)))
    await act(async () => button('批注').click())
    await act(async () => button('生成修改建议').click())
    await act(async () => button('属性').click())
    await act(async () => complete())
    expect(container.querySelector('[role="complementary"]')?.textContent).toContain('YAML')
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })

  it('delegates restoration with the reviewed current and history content', async () => {
    const next = props()
    const revision = { fingerprint: 'baseline', size: 4, modifiedAt: 1 }
    const entry = { id: 'old-id', path, revision, content: 'Previous\n', createdAt: '2026-11-01T00:00:00Z', source: 'user' }
    const restore = vi.fn(async () => ({ ok: true, snapshot: entry }))
    const readFresh = vi.fn(async () => ({ path, content: 'Unseen', revision: { fingerprint: 'external', size: 6, modifiedAt: 2 } }))
    Object.defineProperty(window, 'workwise', { configurable: true, value: {
      listDocumentHistory: vi.fn(async () => ({ entries: [entry], total: 1, truncated: false, limit: 200 })),
      getDocumentHistoryEntry: vi.fn(async () => entry), restoreDocumentHistory: restore, readDocumentSnapshot: readFresh
    } })
    await act(async () => root.render(createElement(WriteDocumentToolsPanel, next)))
    await act(async () => button('历史').click())
    const entryButton = [...container.querySelectorAll('button')].find((item) => item.textContent?.includes('4 B'))!
    await act(async () => entryButton.click())
    await act(async () => button('恢复此版本').click())
    expect(readFresh).not.toHaveBeenCalled()
    expect(restore).not.toHaveBeenCalled()
    expect(next.onRestoreHistory).toHaveBeenCalledWith('old-id', next.content, 'Previous\n')
  })

  it('does not put a late history selection into a newly opened document panel', async () => {
    const next = props()
    let complete!: (entry: unknown) => void
    const revision = { fingerprint: 'baseline', size: 4, modifiedAt: 1 }
    const entry = { id: 'old-id', path, revision, content: 'Old document history', createdAt: '2026-11-01T00:00:00Z', source: 'user' }
    Object.defineProperty(window, 'workwise', { configurable: true, value: {
      listDocumentHistory: vi.fn(async () => ({ entries: [entry], total: 1, truncated: false, limit: 200 })),
      getDocumentHistoryEntry: vi.fn(() => new Promise((resolve) => { complete = resolve }))
    } })
    await act(async () => root.render(createElement(WriteDocumentToolsPanel, next)))
    await act(async () => button('历史').click())
    await act(async () => button('4 B').click())
    await act(async () => root.render(createElement(WriteDocumentToolsPanel, { ...next, path: '/tmp/docs/other.md', content: 'Other document' })))
    await act(async () => button('历史').click())
    await act(async () => complete(entry))
    expect(container.textContent).not.toContain('Old document history')
    expect([...container.querySelectorAll('button')].some((item) => item.textContent === '恢复此版本')).toBe(false)
  })

  it('does not remove an unclosed metadata block when adding properties', () => {
    expect(replaceDocumentFrontmatter('---\nunclosed\nBody', 'title: Added')).toBe('---\ntitle: Added\n---\n---\nunclosed\nBody')
  })

  it('exposes scheme consistency check, review disposition controls, Word comment import trigger, and review response table export', async () => {
    const onExportReviewResponseTable = vi.fn<(markdown: string, suggestedTitle: string) => Promise<void>>(async () => undefined)
    const item: DocumentComment = {
      id: 'c-review-1',
      path,
      text: '请改用 GB 50026-2020。',
      anchor: { from: 0, to: 13, text: 'GB 50026-2007' },
      status: 'open',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z'
    }
    Object.defineProperty(window, 'workwise', {
      configurable: true,
      value: {
        listDocumentComments: vi.fn(async () => [item]),
        getDocumentSemantics: vi.fn(async () => frontmatter)
      }
    })
    const next = {
      ...props(),
      content: '---\ntitle: 方案测试\n---\n# 依据\n依据 GB 50026-2007 执行。\n',
      onExportReviewResponseTable
    }
    await act(async () => root.render(createElement(WriteDocumentToolsPanel, next)))
    await act(async () => button('批注').click())

    // Word 批注导入按钮与一致性检查按钮可见
    expect(container.querySelector('[data-testid="write-import-docx-comments-btn"]')).not.toBeNull()
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="write-consistency-check-comments-btn"]')!.click())
    expect(container.querySelector('[data-testid="write-consistency-report"]')?.textContent).toContain('GB 50026-2007')

    // 处理结论下拉框
    const disposition = container.querySelector<HTMLSelectElement>('[data-testid="comment-disposition-c-review-1"]')!
    await act(async () => {
      disposition.value = 'accepted'
      disposition.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const responseInput = container.querySelector<HTMLInputElement>('input[aria-label="回复说明"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(responseInput, '已替换为 GB 50026-2020')
      responseInput.dispatchEvent(new Event('input', { bubbles: true }))
    })

    // 导出评审意见回复表
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="write-export-review-response-btn"]')!.click())
    expect(onExportReviewResponseTable).toHaveBeenCalledOnce()
    const [exportedMd] = onExportReviewResponseTable.mock.calls[0]!
    expect(exportedMd).toContain('内审/专家评审意见回复表')
    expect(exportedMd).toContain('已采纳')
    expect(exportedMd).toContain('已替换为 GB 50026-2020')
  })

  it('performs automatic one-time non-destructive migration of legacy localStorage reviewMeta into sidecar IPC', async () => {
    const legacyKey = `workwise.write.reviewMeta:${path}`
    const migratedKey = `workwise.write.reviewMetaMigrated:${path}`
    localStorage.removeItem(migratedKey)
    localStorage.setItem(
      legacyKey,
      JSON.stringify({
        'legacy-c1': {
          reviewer: '旧版张专家',
          severity: 'major',
          disposition: 'accepted',
          responseNote: '旧版历史回复',
          standardRef: 'GB 50911-2013'
        }
      })
    )
    const updateComment = vi.fn(async (payload) => ({
      id: payload.id,
      path: payload.path,
      text: '原有批注',
      anchor: { from: 0, to: 4, text: 'Body' },
      status: payload.status ?? 'open',
      createdAt: '2026-11-01T00:00:00Z',
      updatedAt: '2026-12-22T00:00:00Z',
      reviewer: payload.reviewer,
      severity: payload.severity,
      disposition: payload.disposition,
      responseNote: payload.responseNote,
      standardRef: payload.standardRef
    }))
    const res = await migrateLegacyLocalReviewComments({
      workspaceRoot: '/tmp/docs',
      path,
      sidecarComments: [{
        id: 'legacy-c1',
        path,
        text: '原有批注',
        anchor: { from: 0, to: 4, text: 'Body' },
        status: 'open',
        createdAt: '2026-11-01T00:00:00Z',
        updatedAt: '2026-11-01T00:00:00Z'
      }],
      updateComment
    })

    expect(res.migratedCount).toBe(1)
    expect(updateComment).toHaveBeenCalledWith(expect.objectContaining({
      id: 'legacy-c1',
      reviewer: '旧版张专家',
      severity: 'major',
      disposition: 'accepted',
      responseNote: '旧版历史回复',
      standardRef: 'GB 50911-2013'
    }))
    // Non-destructive: legacy localStorage record is preserved while marked migrated
    expect(localStorage.getItem(legacyKey)).not.toBeNull()
    expect(localStorage.getItem(migratedKey)).toBe('1')

    // Second run is a no-op
    updateComment.mockClear()
    const second = await migrateLegacyLocalReviewComments({
      workspaceRoot: '/tmp/docs',
      path,
      sidecarComments: res.comments,
      updateComment
    })
    expect(second.migratedCount).toBe(0)
    expect(updateComment).not.toHaveBeenCalled()
    localStorage.removeItem(legacyKey)
    localStorage.removeItem(migratedKey)
  })
})
