// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { validateSchemeConsistency } from '@shared/engineering-project-profile'
import {
  SurveyPreDesignWorkbench,
  type SchemeWriteHandoffPayload
} from './SurveyPreDesignWorkbench'

describe('SurveyPreDesignWorkbench', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  async function selectAccessibleOption(testId: string, optionValue: string): Promise<void> {
    const trigger = container.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!
    expect(trigger, `AccessibleSelect ${testId} should exist`).not.toBeNull()
    await act(async () => {
      trigger.click()
    })
    const listbox = document.body.querySelector<HTMLElement>(`[data-testid="${testId}-listbox"]`)!
    expect(listbox, `Listbox for ${testId} should open`).not.toBeNull()
    const option = listbox.querySelector<HTMLButtonElement>(`[role="option"][data-value="${optionValue}"]`)!
    expect(option, `Option ${optionValue} in ${testId} should exist`).not.toBeNull()
    await act(async () => {
      option.click()
    })
  }

  async function setInputValue(testId: string, value: string): Promise<void> {
    const input = container.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`)!
    expect(input, `Input ${testId} should exist`).not.toBeNull()
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  it('computes live deterministic results across all 3 sub-tabs with zero native <select> elements', async () => {
    await act(async () => {
      root.render(createElement(SurveyPreDesignWorkbench, { locale: 'zh-CN' }))
    })

    // Sub-tab 1: Scheme & Point Layout Wizard
    expect(container.querySelectorAll('select')).toHaveLength(0)
    expect(container.querySelector('[data-testid="predesign-panel-scheme"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="predesign-protection-grade-badge"]')?.textContent).toContain('一级保护')

    // Change min clearance to 4.0 m -> immediately upgrades to 特级保护 & adds 静力水准 JLS
    await setInputValue('predesign-clearance-input', '4.0')
    expect(container.querySelector('[data-testid="predesign-protection-grade-badge"]')?.textContent).toContain('特级保护')
    expect(container.textContent).toContain('JLS')

    // Switch line type via AccessibleSelect to hsr-ballastless -> generates TB 10601 7-digit CPIII IDs
    await selectAccessibleOption('predesign-line-type-select', 'hsr-ballastless')
    expect(container.textContent).toContain('CP3')
    expect(container.textContent).toContain('1210101')
    expect(container.querySelectorAll('select')).toHaveLength(0)

    // Sub-tab 2: Control Network A-Priori Q_xx & Tunnel Breakthrough Predictor
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="predesign-tab-precision"]')!.click()
    })
    expect(container.querySelector('[data-testid="predesign-panel-precision"]')).not.toBeNull()
    expect(container.querySelectorAll('select')).toHaveLength(0)
    expect(container.querySelector('[data-testid="predesign-network-verdict"]')?.textContent).toContain('符合规范限差')
    expect(container.querySelector('[data-testid="predesign-weakest-point"]')?.textContent).toContain('mm')
    expect(container.querySelector('[data-testid="predesign-mq-total"]')?.textContent).toContain('mm')
    expect(container.querySelector('[data-testid="predesign-mh-total"]')?.textContent).toContain('mm')
    const gyroRows = container.querySelectorAll('[data-testid="predesign-gyro-whatif-table"] tbody tr')
    expect(gyroRows).toHaveLength(4)

    // Switch network preset via AccessibleSelect to grade2-leveling
    await selectAccessibleOption('predesign-network-preset-select', 'grade2-leveling')
    expect(container.textContent).toContain('SZ-0')
    expect(container.querySelector('[data-testid="predesign-network-verdict"]')?.textContent).toContain('符合规范限差')

    // Switch gyro edges to 0 on 2000m tunnel -> fails lateral limit
    await selectAccessibleOption('predesign-gyro-edges-select', '0')
    expect(container.querySelector('[data-testid="predesign-breakthrough-verdict"]')?.textContent).toContain('超限')

    // Sub-tab 3: Horizontal/Vertical Alignment Curve & Stakeout Export
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="predesign-tab-curve"]')!.click()
    })
    expect(container.querySelector('[data-testid="predesign-panel-curve"]')).not.toBeNull()
    expect(container.querySelectorAll('select')).toHaveLength(0)
    expect(container.querySelector('[data-testid="predesign-curve-elements"]')?.textContent).toContain('ZH 直缓')
    expect(container.querySelector('[data-testid="predesign-curve-elements"]')?.textContent).toContain('HZ 缓直')

    const csvPreview = container.querySelector('[data-testid="predesign-stakeout-preview"]')?.textContent ?? ''
    expect(csvPreview).toContain('PointID,Chainage,Offset_m,X_North_m,Y_East_m')

    // Switch export format via AccessibleSelect to Leica GSI-16
    await selectAccessibleOption('predesign-export-format-select', 'leica-gsi')
    const gsiPreview = container.querySelector('[data-testid="predesign-stakeout-preview"]')?.textContent ?? ''
    expect(gsiPreview).toContain('*110001+')
    expect(gsiPreview).toContain('81..10')
    expect(gsiPreview).toContain('82..10')

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="predesign-export-stakeout-btn"]')!.click()
    })
    expect(container.textContent).toContain('LEICA-GSI')
  })

  it('emits a standards-compliant Markdown scheme handoff with blank signoffs and pre-estimation appendix', async () => {
    const received: SchemeWriteHandoffPayload[] = []
    const onSend = vi.fn(async (payload: SchemeWriteHandoffPayload) => {
      received.push(payload)
    })

    await act(async () => {
      root.render(
        createElement(SurveyPreDesignWorkbench, {
          defaultProjectName: '某市地铁 5 号线保护区监测项目',
          locale: 'zh-CN',
          onSendSchemeToWrite: onSend
        })
      )
    })

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="predesign-send-to-write-btn"]')!.click()
    })

    expect(onSend).toHaveBeenCalledTimes(1)
    const payload = received[0]!
    expect(payload.fileName).toBe('某市地铁 5 号线保护区监测项目_实施方案.md')
    expect(payload.markdown).toContain('---')
    expect(payload.markdown).toContain('## 8 控制网精度预演、贯通误差预计与布点附表')
    expect(payload.markdown).toContain('### 测点布设表')
    expect(payload.markdown).toContain('### 控制指标表')
    expect(payload.markdown).toContain('### 监测频率表')
    expect(payload.markdown).toContain('### 仪器配置与工作量估算表')

    // Must pass RailWise deterministic scheme cross-table consistency auditor with 0 errors!
    const report = validateSchemeConsistency(payload.markdown)
    expect(report.ok).toBe(true)
    expect(report.errors).toHaveLength(0)

    expect(container.querySelector('[data-testid="predesign-handoff-status"]')?.textContent).toContain('推送至写作台')
  })
})
