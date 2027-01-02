// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TunnelVisionDefectPanel } from './TunnelVisionDefectPanel'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  if (root) await act(async () => root.unmount())
  container?.remove()
})

describe('Wave B3: TunnelVisionDefectPanel (RuiJian) DOM workflow', () => {
  it('renders unwrapped SVG, adds a defect, syncs grounded fields to report host, and has zero native <select> leaks', async () => {
    const runtimeRequest = vi.fn(async (path: string, method?: string) => {
      if (path.startsWith('/v1/engineering/reports/host?') && method === 'GET') {
        return { reports: [] }
      }
      if (path === '/v1/engineering/reports/host' && method === 'POST') {
        return { report: { reportId: 'rep_vision_01', revision: 1 } }
      }
      return {}
    })

    await act(async () => {
      root.render(
        createElement(TunnelVisionDefectPanel, {
          projectId: 'proj-vision-1',
          projectName: '宁波地铁1号线',
          isZh: true,
          runtimeReady: true,
          runtimeRequest: runtimeRequest as never
        })
      )
    })

    // Zero native <select> elements
    expect(container.querySelectorAll('select').length).toBe(0)
    expect(container.querySelector('[data-testid="ruijian-overall-severity"]')?.textContent).toContain('IV 级')
    expect(container.querySelector('[data-testid="ruijian-unwrapped-svg"] svg')).toBeTruthy()
    expect(container.querySelectorAll('[data-testid="ruijian-defect-tbody"] tr').length).toBe(5)

    // Add a new field defect
    await act(async () => {
      ;(container.querySelector('[data-testid="ruijian-add-defect-btn"]') as HTMLButtonElement).click()
    })
    expect(container.querySelectorAll('[data-testid="ruijian-defect-tbody"] tr').length).toBe(6)

    // Sync grounded fields to report host
    await act(async () => {
      ;(container.querySelector('[data-testid="ruijian-sync-report-host"]') as HTMLButtonElement).click()
    })
    expect(container.querySelector('[data-testid="ruijian-sync-notice"]')?.textContent).toContain('rep_vision_01')
  })
})
