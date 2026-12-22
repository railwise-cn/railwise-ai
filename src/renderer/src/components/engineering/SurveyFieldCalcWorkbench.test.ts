// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { SurveyFieldCalcWorkbench } from './SurveyFieldCalcWorkbench'

let host: HTMLDivElement
let root: Root
const runtimeRequest = vi.fn()
const clipboardWriteText = vi.fn()

function findButton(labelPart: string): HTMLButtonElement {
  const buttons = [...host.querySelectorAll('button')]
  const found = buttons.find((b) => b.textContent?.includes(labelPart))
  if (!found) {
    throw new Error(`Button containing "${labelPart}" not found. Available: ${buttons.map((b) => b.textContent).join(' | ')}`)
  }
  return found
}

async function click(el: HTMLElement): Promise<void> {
  await act(async () => {
    el.click()
  })
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  await i18n.changeLanguage('zh')
  runtimeRequest.mockReset()
  clipboardWriteText.mockReset().mockResolvedValue(undefined)
  Object.assign(window, { workwise: { runtimeRequest } })
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: clipboardWriteText }
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

describe('SurveyFieldCalcWorkbench', () => {
  it('runs all 6 field calculation tabs locally with live tables, pass/fail badges, and CSV/Markdown copy', async () => {
    await act(async () => {
      root.render(createElement(SurveyFieldCalcWorkbench, { runtimeReady: false }))
    })

    // Tab 1: Polar Stakeout
    await click(findButton('执行计算'))
    expect(host.textContent).toContain('90°00′00.0″')
    expect(host.textContent).toContain('120.0000')
    await click(findButton('复制 Markdown 表'))
    expect(clipboardWriteText).toHaveBeenCalledTimes(1)
    expect(clipboardWriteText.mock.calls[0]![0]).toContain('| 点号 | 设计X |')

    // Tab 2: 3D Alignment Forward, Curved Inverse, and LandXML 1.2
    await click(findButton('三维曲线与 LandXML'))
    await click(findButton('执行计算'))
    expect(host.textContent).toContain('DK1+050.000')
    await click(findButton('曲线解析反算'))
    await click(findButton('执行计算'))
    expect(host.textContent).toContain('T1')
    await click(findButton('LandXML 1.2 导入导出'))
    await click(findButton('执行计算'))
    const xmlArea = host.querySelector('textarea[placeholder*="LandXML"]') as HTMLTextAreaElement
    expect(xmlArea.value).toContain('<LandXML')
    await click(findButton('解析校验 LandXML'))
    expect(host.textContent).toContain('LandXML 导入校验通过')

    // Tab 3: Shield Attitude Guidance
    await click(findButton('盾构姿态引导'))
    await click(findButton('执行计算'))
    expect(host.textContent).toContain('第 328 环盾构姿态评估结果')
    expect(host.textContent).toContain('综合状态：')

    // Tab 4: Tunnel Section Overbreak
    await click(findButton('断面超欠挖'))
    await click(findButton('执行计算'))
    expect(host.textContent).toContain('DK12+350')
    expect(host.textContent).toContain('侵限')

    // Tab 5: Geotech Check (Inclinometer / Axial Force / Water Level)
    await click(findButton('基坑测斜/轴力/水位'))
    await click(findButton('执行计算'))
    expect(host.textContent).toContain('测斜最大位移')
    await click(findButton('支撑轴力 (60/70/80%)'))
    await click(findButton('执行计算'))
    expect(host.textContent).toContain('最大支撑轴力')
    await click(findButton('地下水位检核'))
    await click(findButton('执行计算'))
    expect(host.textContent).toContain('最大降深')

    // Tab 6: Gauss (t-T) & Offset Elevation Reduction
    await click(findButton('高斯(t-T)与抵偿改化'))
    await click(findButton('执行计算'))
    expect(host.textContent).toContain('方向改化 δ₁₂')
    expect(host.textContent).toContain('cm/km')
    await click(findButton('复制 CSV'))
    expect(clipboardWriteText).toHaveBeenCalledTimes(2)
  })

  it('calls runtime REST API when runtimeReady is true', async () => {
    runtimeRequest.mockResolvedValueOnce({
      ok: true,
      status: 200,
      body: JSON.stringify({
        ok: true,
        result: {
          axisOrder: 'NE',
          conventionNote: 'NE',
          station: { id: 'ST01', x: 1000, y: 500 },
          backsight: { id: 'BS01', x: 1120, y: 500, azimuthDeg: 0, azimuthDms: '0°00′00.0″', horizontalDistanceM: 120 },
          pointCount: 1,
          targets: [
            {
              pointId: 'P1',
              designX: 1000,
              designY: 620,
              azimuthDeg: 90,
              azimuthDms: '90°00′00.0″',
              horizontalAngleDeg: 90,
              horizontalAngleDms: '90°00′00.0″',
              horizontalDistanceM: 120
            }
          ]
        }
      })
    })

    await act(async () => {
      root.render(createElement(SurveyFieldCalcWorkbench, { runtimeReady: true, initialTab: 'polar-stakeout' }))
    })
    await click(findButton('执行计算'))
    expect(runtimeRequest).toHaveBeenCalledTimes(1)
    expect(runtimeRequest.mock.calls[0]![0]).toBe('/v1/engineering/field-calc/polar-stakeout')
    expect(host.textContent).toContain('90°00′00.0″')
  })
})
