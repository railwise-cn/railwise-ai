// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HsrSpecialAnalysisPanel } from './HsrSpecialAnalysisPanel'

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto =
    input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('HsrSpecialAnalysisPanel — 3D Laser Scan Cross-Section & Operational 13-Category Archive', () => {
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

  it('uses AccessibleSelect with zero native <select> elements and renders the 3D laser scan tab with live SVG & convergence metrics', async () => {
    await act(async () => {
      root.render(
        createElement(HsrSpecialAnalysisPanel, {
          workspaceRoot: '/tmp/railwise-ws',
          projectId: 'proj-metro-3',
          projectRevision: 1,
          projectName: '地铁 3 号线运营期结构监测',
          hasDataset: false,
          runtimeReady: true,
          onOpenAi: vi.fn()
        })
      )
    })

    // Zero native <select> elements on initial tab
    expect(container.querySelectorAll('select')).toHaveLength(0)

    // Switch to 4th sub-tab: 三维激光扫描断面
    const laserTab = container.querySelector<HTMLButtonElement>('[data-testid="special-tab-laser-scan"]')
    expect(laserTab).not.toBeNull()
    expect(laserTab?.textContent).toContain('三维激光扫描断面')

    await act(async () => {
      laserTab!.click()
    })

    expect(container.querySelectorAll('select')).toHaveLength(0)
    expect(container.querySelector('[data-testid="special-panel-laser-scan"]')).not.toBeNull()

    // Click built-in synthetic metro shield sample loader
    const loadBtn = container.querySelector<HTMLButtonElement>('[data-testid="laser-scan-load-sample"]')
    expect(loadBtn).not.toBeNull()
    expect(loadBtn?.textContent).toContain('载入盾构区间扫描示例')
    await act(async () => {
      loadBtn!.click()
    })

    // Verify registration gate badge (<= 2.0mm passed), convergence metrics, ellipticity, clearance, and inline SVG
    const regBadge = container.querySelector('[data-testid="laser-scan-registration-badge"]')!
    expect(regBadge.textContent).toContain('拼接检核闸门通过')
    expect(regBadge.textContent).toContain('≤ 2.0mm')

    expect(container.querySelector('[data-testid="laser-scan-dh"]')?.textContent).toContain('+16.00 mm')
    expect(container.querySelector('[data-testid="laser-scan-dv"]')?.textContent).toContain('-16.00 mm')
    expect(container.querySelector('[data-testid="laser-scan-ellipticity"]')?.textContent).toContain('5.82 ‰')
    expect(container.querySelector('[data-testid="laser-scan-clearance"]')?.textContent).toContain('8.00 / +8.00 mm')

    const svgEl = container.querySelector('[data-testid="laser-scan-svg-container"] svg')
    expect(svgEl).not.toBeNull()
    expect(svgEl?.querySelector('polyline')).not.toBeNull()
    expect(svgEl?.querySelectorAll('circle').length).toBeGreaterThan(10)

    // Live edit checkpoint RMSE > 2.0mm -> triggers immediate REGISTRATION_EXCEEDED blocking gate
    const rmseInput = container.querySelector<HTMLInputElement>('[data-testid="laser-scan-rmse-input"]')!
    await act(async () => {
      setInputValue(rmseInput, '2.45')
    })

    const blockedBadge = container.querySelector('[data-testid="laser-scan-registration-badge"]')!
    expect(blockedBadge.textContent).toContain('REGISTRATION_EXCEEDED')
    expect(blockedBadge.textContent).toContain('阻断')
    expect(container.querySelector('[data-testid="laser-scan-svg-container"]')?.textContent).toContain('拼接超限阻断')
  })

  it('renders the operational 13-category archive self-check card, updates completeness live, and exports 归档自检清单.md', async () => {
    const writeWorkspaceFile = vi.fn(async () => ({ ok: true as const }))
    Object.assign(window, {
      workwise: {
        writeWorkspaceFile
      }
    })

    await act(async () => {
      root.render(
        createElement(HsrSpecialAnalysisPanel, {
          workspaceRoot: '/tmp/railwise-ws',
          projectId: 'proj-metro-3',
          projectRevision: 1,
          projectName: '地铁 3 号线运营期结构监测',
          hasDataset: false,
          runtimeReady: true,
          onOpenAi: vi.fn()
        })
      )
    })

    const archiveCard = container.querySelector('[data-testid="special-archive-selfcheck"]')
    expect(archiveCard).not.toBeNull()
    expect(archiveCard?.textContent).toContain('运营期 13 类归档自检')
    expect(archiveCard?.textContent).toContain('01_合同与任务书')
    expect(archiveCard?.textContent).toContain('13_归档移交清册')
    // Default sample misses mandatory 05 & 13
    expect(container.querySelector('[data-testid="archive-completeness-badge"]')?.textContent).toContain('缺 2 个必归档类')

    // Add missing mandatory files live -> becomes ready for handover
    const textarea = container.querySelector<HTMLTextAreaElement>('[data-testid="archive-files-textarea"]')!
    await act(async () => {
      setInputValue(
        textarea,
        `${textarea.value}\n05_初始值观测成果/初始值审批表.pdf\n13_归档移交清册/归档清单.json`
      )
    })
    expect(container.querySelector('[data-testid="archive-completeness-badge"]')?.textContent).toContain('必归档齐全')

    // Export 归档自检清单.md to workspace
    const exportBtn = container.querySelector<HTMLButtonElement>('[data-testid="archive-export-markdown"]')!
    await act(async () => {
      exportBtn.click()
    })
    expect(writeWorkspaceFile).toHaveBeenCalledTimes(1)
    expect(writeWorkspaceFile).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceRoot: '/tmp/railwise-ws',
        path: expect.stringContaining('归档自检清单.md'),
        content: expect.stringContaining('运营期监测 13 类标准归档自检清单')
      })
    )

    // Toggle collapse works cleanly
    const toggleBtn = container.querySelector<HTMLButtonElement>('[data-testid="special-archive-toggle"]')!
    await act(async () => {
      toggleBtn.click()
    })
    expect(container.querySelector('[data-testid="archive-files-textarea"]')).toBeNull()
  })
})
