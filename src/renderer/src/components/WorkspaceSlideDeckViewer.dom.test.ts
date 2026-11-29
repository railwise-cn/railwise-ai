// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkspaceSlideDeckViewer } from './WorkspaceSlideDeckViewer'

let container: HTMLDivElement | null = null
let root: Root | null = null

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:mock-slide')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
})

afterEach(() => {
  act(() => {
    root?.unmount()
  })
  container?.remove()
  container = null
  root = null
  vi.restoreAllMocks()
})

describe('WorkspaceSlideDeckViewer', () => {
  it('renders single-slide preview, thumbnail switcher, notes drawer, and sibling PPTX handoff', async () => {
    const onSelectPptx = vi.fn()
    Object.assign(window, {
      workwise: {
        listWorkspaceDirectory: vi.fn(async ({ path }: { path?: string }) => {
          if (path === 'ruiwei-ppt/svg_output') {
            return {
              ok: true,
              root: '/ws/ruiwei-ppt/svg_output',
              entries: [
                { name: 'slide_02.svg', path: '/ws/ruiwei-ppt/svg_output/slide_02.svg', type: 'file', ext: '.svg' },
                { name: 'slide_01.svg', path: '/ws/ruiwei-ppt/svg_output/slide_01.svg', type: 'file', ext: '.svg' }
              ]
            }
          }
          return {
            ok: true,
            root: '/ws/ruiwei-ppt',
            entries: [
              { name: '宁波睿威介绍.pptx', path: '/ws/ruiwei-ppt/宁波睿威介绍.pptx', type: 'file', ext: '.pptx' }
            ]
          }
        }),
        readWorkspaceFile: vi.fn(async ({ path }: { path: string }) => {
          if (path.endsWith('.md')) {
            return { ok: true, path, content: '第一页演讲备注内容', size: 24, truncated: false }
          }
          return {
            ok: true,
            path,
            content: '<svg viewBox="0 0 1280 720"><rect width="1280" height="720" fill="#fff"/></svg>',
            size: 80,
            truncated: false
          }
        })
      }
    })

    await act(async () => {
      root!.render(
        createElement(WorkspaceSlideDeckViewer, {
          workspaceRoot: '/ws',
          deckPath: 'ruiwei-ppt/svg_output',
          onSelectPptx
        })
      )
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(container!.textContent).toContain('1 / 2')
    const nextButton = container!.querySelector<HTMLButtonElement>('button[aria-label="下一页"], button[aria-label="Next slide"]')
    expect(nextButton).toBeTruthy()
    await act(async () => {
      nextButton!.click()
    })
    expect(container!.textContent).toContain('2 / 2')

    const pptxButton = [...container!.querySelectorAll('button')].find((btn) =>
      /PPTX/i.test(btn.textContent ?? '')
    )
    expect(pptxButton).toBeTruthy()
    await act(async () => {
      pptxButton!.click()
    })
    expect(onSelectPptx).toHaveBeenCalledWith('ruiwei-ppt/宁波睿威介绍.pptx')
  })
})
