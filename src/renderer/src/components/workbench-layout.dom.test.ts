// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { previewWorkspaceFile } from '../lib/workspace-file-preview'
import type { SessionDeliverableEntry } from '../lib/session-deliverables'
import { useWorkbenchLayout } from './workbench-layout'

let host: HTMLDivElement, root: Root, width: number, notifyResize: () => void
function Harness(props: {
  route?: 'chat' | 'plugins' | 'engineering' | 'write'
  threadId?: string
  workspaceRoot?: string
  latestAutoOpenFileDeliverable?: { key: string; target: { path: string; workspaceRoot?: string } } | null
  sessionDeliverables?: SessionDeliverableEntry[]
  defaultFilePreviewTarget?: { path: string; workspaceRoot?: string } | null
  closeTargetOverride?: { path: string; workspaceRoot?: string } | null
}) {
  const {
    route = 'chat',
    threadId = 'thread',
    workspaceRoot = '/workspace',
    latestAutoOpenFileDeliverable = null,
    sessionDeliverables,
    defaultFilePreviewTarget = null,
    closeTargetOverride = null
  } = props
  const layout = useWorkbenchLayout({
    route,
    workspaceRoot,
    activeThreadId: threadId,
    latestAutoOpenDevPreviewUrl: null,
    latestDevPreviewUrl: 'http://127.0.0.1/report.html',
    latestAutoOpenFileDeliverable,
    sessionDeliverables,
    defaultFilePreviewTarget,
    writeAssistantOpen: false
  })
  return createElement('div', { ref: layout.shellRef, id: 'layout-host' },
    createElement('output', null, JSON.stringify({ left: layout.leftSidebarWidth, right: layout.rightSidebarWidth,
      collapsed: layout.leftSidebarCollapsed, overlay: layout.activeOverlay, rightVisible: layout.rightPanelVisible,
      rightPanelMode: layout.rightPanelMode, filePath: layout.filePreviewTarget?.path ?? null,
      openTabs: layout.filePreviewTabs.map((item) => item.path),
      visibleDeliverables: layout.visibleDeliverables.map((item) => item.path),
      badgeCount: layout.fileSidebarBadgeCount,
      pendingNotice: layout.pendingDeliverableNotice?.key ?? null })),
    createElement('button', { id: 'navigation', onClick: layout.toggleLeftSidebar }, 'navigation'),
    createElement('button', { id: 'preview', onClick: layout.openDevPreview }, 'preview'),
    createElement('button', { id: 'file-panel', onClick: () => layout.toggleRightPanelMode('file') }, 'file'),
    createElement('button', { id: 'sdd-ai-panel', onClick: () => layout.setRightPanelMode('sdd-ai') }, 'sdd-ai'),
    createElement('button', { id: 'open-pending-notice', onClick: layout.openPendingDeliverableNotice }, 'open-pending-notice'),
    createElement('button', {
      id: 'close-active-tab',
      onClick: () => {
        const target = closeTargetOverride ?? layout.filePreviewTarget
        if (target) layout.closeFilePreviewTab(target)
      }
    }, 'close-active-tab'),
    createElement('button', { id: 'close-all-tabs', onClick: layout.closeAllFilePreviewTabs }, 'close-all-tabs'),
    createElement('button', { id: 'wide-inspector', onClick: () => layout.setRightSidebarWidth(700) }, 'wide'),
    createElement('div', { id: 'resize-left', onPointerDown: layout.beginLeftResize }))
}
const read = () => JSON.parse(host.querySelector('output')!.textContent!)
async function click(id: string) { await act(async () => host.querySelector<HTMLButtonElement>(`#${id}`)!.click()) }
async function resize(next: number) { width = next; await act(async () => notifyResize()) }

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  width = 1440
  const storage = new Map<string, string>()
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, String(value)) },
      removeItem: (key: string) => { storage.delete(key) },
      clear: () => { storage.clear() }
    }
  })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.id === 'layout-host' ? width : 0 })
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { notifyResize = callback }
    observe() {} disconnect() {}
  })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.style.zoom = ''; vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('measured workbench resize and navigation preferences', () => {
  it('migrates the old checklist panel preference without reopening a separate panel', async () => {
    window.localStorage.setItem('workwise.layout.rightPanelMode', 'todo')
    await act(async () => root.render(createElement(Harness)))
    expect(read().rightVisible).toBe(false)
    await click('preview')
    expect(read().rightVisible).toBe(true)
  })

  it('preserves wide-window navigation preference while the compact drawer opens and closes', async () => {
    await act(async () => root.render(createElement(Harness)))
    expect(read().collapsed).toBe(false)
    await resize(960)
    expect(read()).toMatchObject({ collapsed: true, overlay: null })
    await click('navigation')
    expect(read()).toMatchObject({ collapsed: false, overlay: 'navigation' })
    await click('navigation')
    await resize(1440)
    expect(read()).toMatchObject({ collapsed: false, overlay: null })
  })

  it('reacts to the actual container even when the outer window stays the same size', async () => {
    await act(async () => root.render(createElement(Harness)))
    await click('preview'); await click('wide-inspector')
    const preferred = window.localStorage.getItem('workwise.layout.rightInspectorWidth')
    await resize(1280)
    expect(read().right).toBeLessThan(700)
    expect(window.localStorage.getItem('workwise.layout.rightInspectorWidth')).toBe(preferred)
    await resize(1920)
    expect(read().right).toBe(700)
    await resize(1100)
    expect(read()).toMatchObject({ overlay: 'inspector', rightVisible: true })
  })

  it('keeps a hidden-on-wide preference and never leaves an invisible inspector blocking another route', async () => {
    await act(async () => root.render(createElement(Harness)))
    await click('navigation'); await click('preview')
    await resize(960); await click('navigation')
    await resize(1440)
    expect(read().collapsed).toBe(true)
    await act(async () => root.render(createElement(Harness, { route: 'plugins' })))
    expect(read()).toMatchObject({ rightVisible: false, overlay: null })
  })

  it('converts a scaled pointer gesture once and cleans up a cancelled drag', async () => {
    document.body.style.zoom = '1.25'
    await act(async () => root.render(createElement(Harness)))
    const before = read().left
    await act(async () => host.querySelector('#resize-left')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 400 })))
    await act(async () => window.dispatchEvent(new PointerEvent('pointermove', { clientX: 500 })))
    expect(read().left).toBe(before + 80)
    window.dispatchEvent(new PointerEvent('pointercancel'))
    expect(document.body.dataset.workbenchResizing).toBeUndefined()
    expect(document.body.style.cursor).toBe('')
    await act(async () => window.dispatchEvent(new PointerEvent('pointermove', { clientX: 800 })))
    expect(read().left).toBe(before + 80)
  })

  it('auto-opens the right sidebar for new deliverables without auto-popping old deliverables on thread switch', async () => {
    await act(async () => root.render(createElement(Harness, { threadId: 'thread-a' })))
    expect(read()).toMatchObject({ rightVisible: false, filePath: null })

    await act(async () =>
      root.render(
        createElement(Harness, {
          threadId: 'thread-a',
          latestAutoOpenFileDeliverable: {
            key: 'deck-v1',
            target: { path: 'output/intro.pptx', workspaceRoot: '/workspace' }
          },
          defaultFilePreviewTarget: { path: 'output/intro.pptx', workspaceRoot: '/workspace' }
        })
      )
    )
    expect(read()).toMatchObject({ rightVisible: true, rightPanelMode: 'file', filePath: 'output/intro.pptx' })

    // Dismissing keeps it closed until user re-opens or a newer deliverable arrives
    await click('file-panel')
    expect(read()).toMatchObject({ rightVisible: false, rightPanelMode: null })

    // Switching to another thread that already had an older deliverable should NOT auto-pop
    await act(async () =>
      root.render(
        createElement(Harness, {
          threadId: 'thread-b',
          latestAutoOpenFileDeliverable: {
            key: 'old-report',
            target: { path: 'report.docx', workspaceRoot: '/workspace' }
          },
          defaultFilePreviewTarget: { path: 'report.docx', workspaceRoot: '/workspace' }
        })
      )
    )
    expect(read()).toMatchObject({ rightVisible: false, rightPanelMode: null })

    // Manually toggling the files button opens the default deliverable for thread-b
    await click('file-panel')
    expect(read()).toMatchObject({ rightVisible: true, rightPanelMode: 'file', filePath: 'report.docx' })
  })

  it('opens the native right file preview panel on the engineering route for deliverables and preview events', async () => {
    await act(async () =>
      root.render(
        createElement(Harness, {
          route: 'engineering',
          threadId: 'eng-thread-1'
        })
      )
    )
    expect(read()).toMatchObject({ rightVisible: false, filePath: null })

    await act(async () => {
      previewWorkspaceFile({ path: '.workwise/deliverables/run-1/report.docx', workspaceRoot: '/workspace' })
    })
    expect(read()).toMatchObject({
      rightVisible: true,
      rightPanelMode: 'file',
      collapsed: true,
      filePath: '.workwise/deliverables/run-1/report.docx'
    })
    expect(window.localStorage.getItem('workwise.layout.leftSidebarCollapsed')).toBe('0')

    // Closing the right file preview restores the left sidebar automatically
    await click('file-panel')
    expect(read()).toMatchObject({
      rightVisible: false,
      rightPanelMode: null,
      collapsed: false
    })
  })

  it('tracks multiple previewed files as tabs and closes individual tabs without collapsing the sidebar', async () => {
    await act(async () =>
      root.render(
        createElement(Harness, {
          route: 'engineering',
          threadId: 'eng-tabs-1'
        })
      )
    )

    await act(async () => {
      previewWorkspaceFile({ path: 'y7/01_原始观测数据/0325.suc', workspaceRoot: '/workspace' })
      previewWorkspaceFile({ path: 'y7/01_原始观测数据/0325c02.suc', workspaceRoot: '/workspace' })
      previewWorkspaceFile({ path: 'y7/03_网形图与误差椭圆/y7-平面控制网图.dxf', workspaceRoot: '/workspace' })
      // Re-opening the first file switches active target without duplicating its tab
      previewWorkspaceFile({ path: 'y7/01_原始观测数据/0325.suc', workspaceRoot: '/workspace' })
    })

    expect(read()).toMatchObject({
      rightVisible: true,
      rightPanelMode: 'file',
      filePath: 'y7/01_原始观测数据/0325.suc',
      openTabs: [
        'y7/01_原始观测数据/0325.suc',
        'y7/01_原始观测数据/0325c02.suc',
        'y7/03_网形图与误差椭圆/y7-平面控制网图.dxf'
      ]
    })

    // Closing active tab switches to adjacent open tab and keeps sidebar open
    await click('close-active-tab')
    expect(read()).toMatchObject({
      rightVisible: true,
      rightPanelMode: 'file',
      filePath: 'y7/01_原始观测数据/0325c02.suc',
      openTabs: [
        'y7/01_原始观测数据/0325c02.suc',
        'y7/03_网形图与误差椭圆/y7-平面控制网图.dxf'
      ]
    })

    // Closing remaining tabs keeps the sidebar open in empty preview state rather than slamming shut
    await click('close-active-tab')
    await click('close-active-tab')
    expect(read()).toMatchObject({
      rightVisible: true,
      rightPanelMode: 'file',
      filePath: null,
      openTabs: []
    })
  })

  it('surfaces a non-blocking deliverable notice instead of modal takeover on narrow viewports (< 1280px)', async () => {
    width = 1024
    await act(async () => root.render(createElement(Harness, { threadId: 'thread-narrow' })))
    await act(async () =>
      root.render(
        createElement(Harness, {
          threadId: 'thread-narrow',
          latestAutoOpenFileDeliverable: {
            key: 'report-v1',
            target: { path: 'output/report.docx', workspaceRoot: '/workspace' }
          }
        })
      )
    )
    expect(read()).toMatchObject({
      rightVisible: false,
      overlay: null,
      pendingNotice: 'report-v1',
      filePath: 'output/report.docx'
    })
    await click('open-pending-notice')
    expect(read()).toMatchObject({
      rightVisible: true,
      rightPanelMode: 'file',
      pendingNotice: null
    })
  })

  it('preserves sdd-ai right panel on the write route without immediately closing it', async () => {
    await act(async () => root.render(createElement(Harness, { route: 'write' })))
    await click('sdd-ai-panel')
    expect(read()).toMatchObject({
      rightVisible: true,
      rightPanelMode: 'sdd-ai'
    })
  })

  it('closes Windows path-variant tabs, clears the corner badge, and never resurrects closed deliverables on reopen or remount', async () => {
    const winRoot = 'C:\\Users\\Alice\\Proj'
    const deliverables: SessionDeliverableEntry[] = [
      {
        key: 'c:/users/alice/proj::output/report.docx',
        versionKey: 'c:/users/alice/proj::output/report.docx::v1',
        target: { path: 'output/report.docx', workspaceRoot: 'C:/Users/Alice/Proj' }
      },
      {
        key: 'c:/users/alice/proj::output/summary.md',
        versionKey: 'c:/users/alice/proj::output/summary.md::v1',
        target: { path: 'output/summary.md', workspaceRoot: 'C:/Users/Alice/Proj' }
      }
    ]

    await act(async () =>
      root.render(
        createElement(Harness, {
          threadId: 'thread-win',
          workspaceRoot: winRoot,
          sessionDeliverables: deliverables,
          defaultFilePreviewTarget: deliverables[0].target,
          closeTargetOverride: {
            path: 'c:\\users\\alice\\proj\\output\\REPORT.DOCX',
            workspaceRoot: 'c:/users/alice/proj/'
          }
        })
      )
    )
    expect(read()).toMatchObject({
      rightVisible: false,
      badgeCount: 2,
      visibleDeliverables: ['output/report.docx', 'output/summary.md']
    })

    // Open file sidebar -> opens first deliverable
    await click('file-panel')
    expect(read()).toMatchObject({
      rightVisible: true,
      rightPanelMode: 'file',
      filePath: 'output/report.docx',
      openTabs: ['output/report.docx'],
      badgeCount: 2
    })

    // Close using a Windows case/slash/absolute variant of the same file -> must close and decrement badge to 1
    await click('close-active-tab')
    expect(read()).toMatchObject({
      rightVisible: true,
      filePath: null,
      openTabs: [],
      visibleDeliverables: ['output/summary.md'],
      badgeCount: 1
    })

    // Close all remaining deliverables -> badge drops to 0
    await click('close-all-tabs')
    expect(read()).toMatchObject({
      filePath: null,
      openTabs: [],
      visibleDeliverables: [],
      badgeCount: 0
    })

    // Collapsing and reopening the file sidebar must NOT resurrect closed deliverables
    await click('file-panel')
    expect(read()).toMatchObject({ rightVisible: false, badgeCount: 0 })
    await click('file-panel')
    expect(read()).toMatchObject({
      rightVisible: true,
      filePath: null,
      openTabs: [],
      visibleDeliverables: [],
      badgeCount: 0
    })

    // Unmount and remount (simulating app restart) -> closed files stay dismissed, badge stays 0, no auto-open
    await act(async () => root.unmount())
    root = createRoot(host)
    await act(async () =>
      root.render(
        createElement(Harness, {
          threadId: 'thread-win',
          workspaceRoot: winRoot,
          sessionDeliverables: deliverables,
          latestAutoOpenFileDeliverable: {
            key: deliverables[0].versionKey,
            target: deliverables[0].target
          },
          defaultFilePreviewTarget: deliverables[0].target
        })
      )
    )
    expect(read()).toMatchObject({
      rightVisible: false,
      filePath: null,
      visibleDeliverables: [],
      badgeCount: 0
    })

    // A newer version of the same deliverable cleanly re-surfaces
    const v2Deliverables: SessionDeliverableEntry[] = [
      {
        key: 'c:/users/alice/proj::output/report.docx',
        versionKey: 'c:/users/alice/proj::output/report.docx::v2',
        target: { path: 'output/report.docx', workspaceRoot: 'C:/Users/Alice/Proj' }
      }
    ]
    await act(async () =>
      root.render(
        createElement(Harness, {
          threadId: 'thread-win',
          workspaceRoot: winRoot,
          sessionDeliverables: v2Deliverables,
          latestAutoOpenFileDeliverable: {
            key: v2Deliverables[0].versionKey,
            target: v2Deliverables[0].target
          },
          defaultFilePreviewTarget: v2Deliverables[0].target
        })
      )
    )
    expect(read()).toMatchObject({
      rightVisible: true,
      filePath: 'output/report.docx',
      visibleDeliverables: ['output/report.docx'],
      badgeCount: 1
    })

    // Explicitly re-opening a previously dismissed file from chat un-dismisses it
    await click('close-all-tabs')
    expect(read()).toMatchObject({ badgeCount: 0, openTabs: [] })
    await act(async () => {
      previewWorkspaceFile({ path: 'C:\\Users\\Alice\\Proj\\output\\report.docx', workspaceRoot: 'c:/users/alice/proj' })
    })
    expect(read()).toMatchObject({
      rightVisible: true,
      filePath: 'C:\\Users\\Alice\\Proj\\output\\report.docx',
      badgeCount: 1
    })
  })
})
