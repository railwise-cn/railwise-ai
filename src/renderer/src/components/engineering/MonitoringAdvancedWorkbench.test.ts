// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MonitoringAdvancedWorkbench } from './MonitoringAdvancedWorkbench'

describe('MonitoringAdvancedWorkbench', () => {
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

  it('navigates all 5 tabs with zero native <select> elements and pushes 9-type special reports to Write workspace', async () => {
    const onSendToWrite = vi.fn(async () => {})

    await act(async () => {
      root.render(
        createElement(MonitoringAdvancedWorkbench, {
          projectId: 'proj-metro-6',
          projectName: '地铁 6 号线保护区监测项目',
          locale: 'zh-CN',
          onSendToWrite
        })
      )
    })

    // Zero native <select> elements
    expect(container.querySelectorAll('select')).toHaveLength(0)
    // Explicit demo-data banner is displayed until real CSV data is imported
    expect(container.querySelector('[data-testid="monitoring-adv-demo-banner"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="monitoring-adv-import-csv"]')).not.toBeNull()

    // Tab 1: Signal & Thermal Separation
    expect(container.querySelector('[data-testid="signal-outlier-count"]')?.textContent).toContain('2')
    expect(container.querySelector('[data-testid="signal-svg-container"] svg')).not.toBeNull()

    // Tab 2: Multi-Model Forecast (switch settlement -> heave)
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="monitoring-adv-tab-forecast"]')!.click()
    })
    expect(container.querySelector('[data-testid="monitoring-adv-panel-forecast"]')?.textContent).toContain('灰色模型 GM(1,1)')
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="forecast-mode-heave"]')!.click()
    })
    expect(container.querySelector('[data-testid="monitoring-adv-panel-forecast"]')?.textContent).toContain('CV 最优')

    // Tab 3: Datum Stability
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="monitoring-adv-tab-datum"]')!.click()
    })
    expect(container.querySelector('[data-testid="datum-gb50911-unstable"]')?.textContent).toContain('BM-03')

    // Tab 4: Profile / Peck / Clearance / TQI
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="monitoring-adv-tab-profile-clearance"]')!.click()
    })
    expect(container.querySelectorAll('select')).toHaveLength(0)
    expect(container.querySelector('[data-testid="peck-summary-text"]')?.textContent).toContain('Peck')

    // Tab 6: Deterministic Geotechnical Monitoring Mechanics Kernel (Wave A · M6)
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="monitoring-adv-tab-geotech-mechanics"]')!.click()
    })
    expect(container.querySelectorAll('select')).toHaveLength(0)
    expect(container.querySelector('[data-testid="geotech-shield-svg"] svg')).not.toBeNull()
    expect(container.querySelector('[data-testid="geotech-pit-svg"] svg')).not.toBeNull()
    expect(container.querySelector('[data-testid="geotech-slope-svg"] svg')).not.toBeNull()
    expect(container.querySelector('[data-testid="geotech-pit-stability-card"]')?.textContent).toContain('Kb=')
    expect(container.querySelector('[data-testid="geotech-mechanics-disclaimer"]')?.textContent).toContain('不替代')

    // Tab 5: 9-Type Special Reports + Push to Write Workspace
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="monitoring-adv-tab-special-reports"]')!.click()
    })
    expect(container.querySelectorAll('select')).toHaveLength(0)
    expect(container.querySelector('[data-testid="special-report-markdown-preview"]')?.textContent).toContain('地铁 6 号线保护区监测项目')

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="special-report-send-to-write"]')!.click()
    })
    expect(onSendToWrite).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[data-testid="special-report-handoff-notice"]')?.textContent).toContain('推送至写作工作区精修')
  })
})
