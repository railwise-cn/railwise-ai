// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MonitoringAlarmCenter } from './MonitoringAlarmCenter'

describe('MonitoringAlarmCenter', () => {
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

  it('renders composite alarm groups and walks acknowledge -> request clearance -> confirm clearance & document preview', async () => {
    const onSendToWrite = vi.fn(async () => {})

    await act(async () => {
      root.render(
        createElement(MonitoringAlarmCenter, {
          projectId: 'proj-m3',
          projectName: '地铁 3 号线保护区监测',
          locale: 'zh-CN',
          onSendToWrite
        })
      )
    })

    // Zero native <select> elements
    expect(container.querySelectorAll('select')).toHaveLength(0)

    // Load demo 3-color + composite ledger
    expect(container.querySelector('[data-testid="alarm-demo-banner"]')).toBeNull()
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="alarm-load-sample"]')!.click()
    })
    expect(container.querySelector('[data-testid="alarm-demo-banner"]')).not.toBeNull()
    expect(container.textContent).toContain('多指标综合报警组')
    expect(container.querySelector('[data-testid="alarm-row-ALM-K12-001"]')).not.toBeNull()

    // Acknowledge ALM-K12-001
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="alarm-ack-ALM-K12-001"]')!.click()
    })
    expect(container.querySelector('[data-testid="alarm-row-ALM-K12-001"]')?.textContent).toContain('已确认')

    // Request clearance -> clearance_pending
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="alarm-req-clear-ALM-K12-001"]')!.click()
    })
    expect(container.querySelector('[data-testid="alarm-state-ALM-K12-001"]')?.textContent).toContain('待消警确认')

    // Confirm clearance -> cleared + 《监测预警消警申请/确认单》 preview
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="alarm-confirm-clear-ALM-K12-001"]')!.click()
    })
    expect(container.querySelector('[data-testid="alarm-state-ALM-K12-001"]')?.textContent).toContain('已消警关闭')
    const preview = container.querySelector('[data-testid="alarm-clearance-doc-preview"]')
    expect(preview).not.toBeNull()
    expect(preview?.textContent).toContain('《监测预警消警申请/确认单》')
    expect(preview?.textContent).toContain('ZDC-12')
  })
})
