// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EngineeringPlanConfirmDialog } from './EngineeringPlanConfirmDialog'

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

describe('EngineeringPlanConfirmDialog (native <dialog> confirmation gate)', () => {
  it('renders native modal dialog without redundant ARIA dialog roles and dispatches confirm/cancel cleanly', async () => {
    const onConfirm = vi.fn()
    const onCancel = vi.fn()

    await act(async () => {
      root.render(
        createElement(EngineeringPlanConfirmDialog, {
          open: true,
          goal: '校核基坑数据并导出监测报告',
          steps: [
            { id: 's1', title: '校核数据', tool: 'monitoring_data_first_check', risk: 'write' },
            { id: 's2', title: '导出报告', tool: 'report_export', risk: 'export' }
          ],
          onConfirm,
          onCancel
        })
      )
    })

    const dialog = container.querySelector<HTMLDialogElement>('[data-testid="engineering-plan-confirm-dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.tagName).toBe('DIALOG')
    // Per Modern Web Guidance: native <dialog> must NOT have redundant role="dialog" or aria-modal
    expect(dialog?.getAttribute('role')).toBeNull()
    expect(dialog?.getAttribute('aria-modal')).toBeNull()
    expect(dialog?.getAttribute('aria-labelledby')).toBeTruthy()
    expect(dialog?.textContent).toContain('写入步骤：1')
    expect(dialog?.textContent).toContain('导出成果：1')

    // Simulate user confirming via form method="dialog" close event
    await act(async () => {
      if (dialog) {
        dialog.returnValue = 'confirm'
        dialog.dispatchEvent(new Event('close'))
      }
    })
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(dialog?.returnValue).toBe('')

    // Simulate user cancelling
    await act(async () => {
      if (dialog) {
        dialog.returnValue = 'cancel'
        dialog.dispatchEvent(new Event('close'))
      }
    })
    expect(onCancel).toHaveBeenCalledTimes(1)
  })
})
