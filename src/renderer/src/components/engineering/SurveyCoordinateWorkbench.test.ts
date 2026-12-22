// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { SurveyCoordinateWorkbench } from './SurveyCoordinateWorkbench'

let host: HTMLDivElement
let root: Root
const runtimeRequest = vi.fn()
const saveWorkspaceFileAs = vi.fn()

function findButton(labelPart: string): HTMLButtonElement {
  const buttons = [...host.querySelectorAll('button')]
  const found = buttons.find((b) => b.textContent?.includes(labelPart))
  if (!found) throw new Error(`Button containing "${labelPart}" not found. Available: ${buttons.map((b) => b.textContent).join(' | ')}`)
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
  saveWorkspaceFileAs.mockReset().mockResolvedValue({ ok: true, path: '/tmp/out.dat' })
  Object.assign(window, { workwise: { runtimeRequest, saveWorkspaceFileAs } })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

describe('SurveyCoordinateWorkbench', () => {
  it('fits nonlinear 7-parameter transform locally, displays residual diagnostics, batch-converts targets, and exports CASS .dat', async () => {
    await act(async () => {
      root.render(createElement(SurveyCoordinateWorkbench, { workspaceRoot: '/workspace', runtimeReady: false }))
    })

    expect(host.textContent).toContain('工程坐标转换')
    await click(findButton('解算参数与残差诊断'))
    expect(host.textContent).toContain('Bursa-Wolf 非线性七参数')
    expect(host.textContent).toContain('G01')
    expect(host.textContent).toContain('正常 (OK)')

    await click(findButton('批量转换目标表'))
    expect(host.textContent).toContain('批量转换成果表 (2 点)')
    expect(host.textContent).toContain('T01')

    await click(findButton('导出南方 CASS .dat'))
    expect(saveWorkspaceFileAs).toHaveBeenCalledTimes(1)
    const call = saveWorkspaceFileAs.mock.calls[0]![0] as { suggestedName: string; dataBase64: string }
    expect(call.suggestedName).toBe('coordinate-converted.dat')
    const decoded = Buffer.from(call.dataBase64, 'base64').toString('utf8')
    expect(decoded).toContain('T01,CP,')
  })

  it('switches to Multi-Model Height Fitting (LOOCV) and Engineering CRS modes and renders accuracy summaries', async () => {
    await act(async () => {
      root.render(createElement(SurveyCoordinateWorkbench, { runtimeReady: false }))
    })

    // Switch to Multi-Model Height Fitting
    await click(findButton('多模型高程拟合 (LOOCV)'))
    await click(findButton('解算参数与残差诊断'))
    expect(host.textContent).toContain('LOOCV 最优模型')
    expect(host.textContent).toContain('二次曲面拟合')
    await click(findButton('批量转换目标表'))
    expect(host.textContent).toContain('H01')

    // Switch to Arbitrary Central Meridian + Offset Elevation Engineering CRS
    await click(findButton('任意中央子午线+抵偿高程面'))
    await click(findButton('自动优化 L0 / Hp'))
    expect(host.textContent).toContain('满足 ≤2.5 cm/km 规范')
    await click(findButton('批量转换目标表'))
    expect(host.textContent).toContain('DK01')
    expect(host.textContent).toContain('≤2.5 合格')
  })

  it('invokes runtime REST API endpoints when runtimeReady is true', async () => {
    runtimeRequest.mockResolvedValueOnce({
      ok: true,
      status: 200,
      body: JSON.stringify({
        ok: true,
        mode: 'similarity-2d',
        result: {
          parameters: { tx: 12.5, ty: 8.5, scale: 1, rotation: 0, scalePpm: 0, rotationArcSec: 0 },
          rmseX: 0.001,
          rmseY: 0.001,
          rmse2d: 0.0014,
          inlierCount: 5,
          outlierCount: 0,
          pointDiagnostics: [
            {
              id: 'CP01',
              sourceX: 1000,
              sourceY: 2000,
              targetX: 1012.5,
              targetY: 2008.5,
              predictedX: 1012.5,
              predictedY: 2008.5,
              residualX: 0,
              residualY: 0,
              residual2d: 0,
              weightFactor: 1,
              standardizedResidual: 0,
              isOutlier: false
            }
          ]
        }
      })
    })

    await act(async () => {
      root.render(createElement(SurveyCoordinateWorkbench, { runtimeReady: true, initialMode: 'similarity-2d' }))
    })

    await click(findButton('解算参数与残差诊断'))
    expect(runtimeRequest).toHaveBeenCalledTimes(1)
    expect(runtimeRequest.mock.calls[0]![0]).toBe('/v1/engineering/coordinate-workbench/fit')
    expect(runtimeRequest.mock.calls[0]![1]).toBe('POST')
    expect(host.textContent).toContain('12.5000')
  })
})
