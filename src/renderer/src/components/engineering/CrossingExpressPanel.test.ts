// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CrossingExpressPanel } from './CrossingExpressPanel'

describe('CrossingExpressPanel', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await act(async () => root.unmount())
    container.remove()
  })

  it('loads automated TPS + Shanghai Huahuan sample, generates joint crossing express with SVG & pushes to Write workspace', async () => {
    const onSendToWrite = vi.fn(
      async (_payload: { fileName: string; markdown: string; projectName: string; reportType?: string }) => {}
    )

    await act(async () => {
      root.render(
        createElement(CrossingExpressPanel, {
          projectName: '通途西路盾构下穿地铁3号线',
          locale: 'zh-CN',
          onSendToWrite
        })
      )
    })

    // Zero native <select> elements
    expect(container.querySelectorAll('select')).toHaveLength(0)

    // Load joint sample (TPS + Shanghai Huahuan)
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="crossing-load-sample"]')!.click()
    })

    // Generate joint crossing express report
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="crossing-generate-btn"]')!.click()
    })

    expect(container.querySelector('[data-testid="crossing-result-section"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="crossing-overall-state"]')?.textContent).toContain('报警')
    expect(container.querySelector('[data-testid="crossing-svg-container"] svg')).not.toBeNull()

    // Send to Write workspace
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="crossing-send-to-write"]')!.click()
    })
    expect(onSendToWrite).toHaveBeenCalledTimes(1)
    expect(onSendToWrite.mock.calls[0]?.[0]?.markdown).toContain('上海华桓静力水准沉降观测明细')
  })
})
