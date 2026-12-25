// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { useWriteWorkspaceStore } from './write-workspace-store'

beforeEach(async () => {
  await i18n.changeLanguage('zh')
  useWriteWorkspaceStore.getState().resetWorkspace()
  useWriteWorkspaceStore.setState({ pendingWriteNotice: null, pendingScrollToEndNonce: 0 })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  useWriteWorkspaceStore.getState().resetWorkspace()
})

describe('insertMarkdownSnippet', () => {
  it('appends visibly and flushes save when an active text Write document is already open', async () => {
    const writeDocumentChecked = vi.fn().mockResolvedValue({
      ok: true,
      snapshot: {
        path: '/tmp/ws/scheme.md',
        content: '# 监测方案\n\n- 依据 **《建筑基坑支护技术规程》（JGJ 120-2012）** 第 4.2.5 条\n',
        size: 80,
        revision: { fingerprint: 'fp-2', size: 80, modifiedAt: '2026-12-25T00:00:00Z' }
      }
    })
    vi.stubGlobal('workwise', { writeDocumentChecked })

    useWriteWorkspaceStore.setState({
      workspaceRoot: '/tmp/ws',
      rootDirectory: '/tmp/ws',
      activeFilePath: '/tmp/ws/scheme.md',
      activeFileKind: 'text',
      fileContent: '# 监测方案\n',
      fileTruncated: false,
      saveStatus: 'saved'
    })

    const res = await useWriteWorkspaceStore.getState().insertMarkdownSnippet(
      '- 依据 **《建筑基坑支护技术规程》（JGJ 120-2012）** 第 4.2.5 条',
      { title: '建筑基坑支护技术规程' }
    )

    expect(res.ok).toBe(true)
    expect(res.mode).toBe('appended')
    expect(res.fileName).toBe('scheme.md')
    expect(useWriteWorkspaceStore.getState().fileContent).toContain('JGJ 120-2012')
    expect(useWriteWorkspaceStore.getState().pendingWriteNotice?.tone).toBe('success')
    expect(useWriteWorkspaceStore.getState().pendingScrollToEndNonce).toBe(1)
    expect(writeDocumentChecked).toHaveBeenCalledTimes(1)
  })

  it('auto-creates and opens a new Markdown draft when no Write document is open', async () => {
    const createFileMock = vi.fn(async (_wsRoot: string, targetPath: string, content = '') => {
      useWriteWorkspaceStore.setState({
        activeFilePath: targetPath,
        activeFileKind: 'text',
        fileContent: content,
        saveStatus: 'saved'
      })
      return targetPath
    })
    const originalCreateFile = useWriteWorkspaceStore.getState().createFile
    useWriteWorkspaceStore.setState({
      workspaceRoot: '/tmp/ws',
      rootDirectory: '/tmp/ws',
      activeFilePath: null,
      activeFileKind: null,
      fileContent: '',
      entriesByDir: { '/tmp/ws': [] },
      createFile: createFileMock
    })

    try {
      const res = await useWriteWorkspaceStore.getState().insertMarkdownSnippet(
        '> **参考资料**：[地铁保护监测要点](https://kb.railwise.cn/monitoring/pit/)',
        { title: '地铁保护监测要点' }
      )
      expect(res.ok).toBe(true)
      expect(res.mode).toBe('created')
      expect(res.fileName).toBe('知识摘录-地铁保护监测要点.md')
      expect(createFileMock).toHaveBeenCalledTimes(1)
      expect(useWriteWorkspaceStore.getState().activeFilePath).toBe('/tmp/ws/知识摘录-地铁保护监测要点.md')
      expect(useWriteWorkspaceStore.getState().fileContent).toContain('地铁保护监测要点')
      expect(useWriteWorkspaceStore.getState().pendingWriteNotice?.message).toContain('已自动新建')
    } finally {
      useWriteWorkspaceStore.setState({ createFile: originalCreateFile })
    }
  })
})
