// @vitest-environment happy-dom

import { act, createElement, useEffect, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createControlNetworkSchematicDoc } from '@shared/survey-design-symbols'
import { useDesignWorkspaceStore } from '../../design/design-workspace-store'
import { useWriteWorkspaceStore } from '../../write/write-workspace-store'
import { useDesignExport } from './useDesignExport'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })
  container.remove()
  Reflect.deleteProperty(window, 'workwise')
  useDesignWorkspaceStore.getState().closeDocument()
  vi.restoreAllMocks()
})

describe('useDesignExport linked SVG write insertion', () => {
  it('embeds a linked SVG figure with docId and updates existing references in-place on re-export', async () => {
    const doc = createControlNetworkSchematicDoc({ title: '地铁控制网图', scale: 1000 })
    useDesignWorkspaceStore.getState().loadDocument(doc, {
      activePageId: doc.pages[0]!.id,
      persistedRevision: doc.revision
    })

    let markdownContent = '# 监测方案\n\n正文章节\n'
    const flushSave = vi.fn(async () => true)
    const refreshWorkspace = vi.fn(async () => undefined)
    useWriteWorkspaceStore.setState({
      workspaceRoot: '/tmp/ws',
      activeFilePath: '/tmp/ws/plan.md',
      activeFileKind: 'text',
      fileTruncated: false,
      fileContent: markdownContent,
      selection: { text: '', ranges: [], charCount: 0 },
      setFileContent: (next: string) => {
        markdownContent = next
        useWriteWorkspaceStore.setState({ fileContent: next })
      },
      flushSave,
      refreshWorkspace
    } as never)

    let exportSeq = 0
    const saveDesignAssetToWrite = vi.fn(async (payload: { fileName: string; dataBase64: string }) => {
      exportSeq += 1
      return {
        ok: true as const,
        path: `/tmp/ws/img/export-${exportSeq}.svg`,
        markdownPath: `img/export-${exportSeq}.svg`,
        createdAt: new Date().toISOString()
      }
    })
    Object.defineProperty(window, 'workwise', {
      configurable: true,
      value: {
        saveDesignAssetToWrite,
        deleteWorkspaceEntry: vi.fn(async () => ({ ok: true }))
      }
    })

    const onOpenWrite = vi.fn()
    const setOperationNotice = vi.fn()
    let api!: ReturnType<typeof useDesignExport>

    function Harness() {
      const nativeRef = useRef(null)
      api = useDesignExport({
        workspaceRoot: '/tmp/ws',
        document: doc,
        editorMode: 'canvas',
        assetDataUrls: {},
        nativeControllerRef: nativeRef,
        flushDesignSave: async () => true,
        onOpenWrite,
        setOperationNotice
      })
      useEffect(() => {}, [])
      return null
    }

    await act(async () => {
      root.render(createElement(Harness))
    })

    // First insert: creates linked SVG comment + image reference
    await act(async () => {
      await api.handleInsertSvgIntoWrite('首期控制网布设示意图')
    })

    expect(saveDesignAssetToWrite).toHaveBeenCalledTimes(1)
    expect(saveDesignAssetToWrite.mock.calls[0]![0].fileName).toMatch(/\.svg$/)
    expect(markdownContent).toContain(`<!-- railwise-design-ref: docId=${doc.id} page=${doc.pages[0]!.id} -->`)
    expect(markdownContent).toContain('![图：首期控制网布设示意图](img/export-1.svg)')

    // Second insert (re-export): updates existing reference in-place instead of duplicating
    await act(async () => {
      await api.handleInsertSvgIntoWrite()
    })
    expect(saveDesignAssetToWrite).toHaveBeenCalledTimes(2)
    expect(markdownContent).toContain('![图：首期控制网布设示意图](img/export-2.svg)')
    expect(markdownContent).not.toContain('img/export-1.svg')
    expect(onOpenWrite).toHaveBeenCalledTimes(2)
  })
})
