// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LevelingNetworkDiagram, RelativePrecisionProfileChart } from './control-network-workbench-parts'
import { HsrSpecialAnalysisPanel } from './HsrSpecialAnalysisPanel'
import { rendererRuntimeClient } from '../../agent/runtime-client'

describe('HSR Precision Surveying UI Components (TSDI Relative Chart, Rectangular Leveling & Special Analysis)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('renders TSDI style RelativePrecisionProfileChart and HSR Rectangular CPIII LevelingNetworkDiagram', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)

    await act(async () => {
      root.render(
        createElement(
          'div',
          null,
          createElement(RelativePrecisionProfileChart, {
            relativeEdges: [
              { from: '0125301', to: '0125303', distanceM: 60, mdxMm: 0.25, mdyMm: 0.22, mdpMm: 0.33 },
              { from: '0125303', to: '0125305', distanceM: 60, mdxMm: 0.28, mdyMm: 0.26, mdpMm: 0.38 },
              { from: '0125305', to: '0125307', distanceM: 60, mdxMm: 0.24, mdyMm: 0.21, mdpMm: 0.32 }
            ],
            stationIds: new Set(['Z012501', 'Z012502']),
            limitMm: 1.0
          }),
          createElement(LevelingNetworkDiagram, {
            points: [
              { id: 'BM01', isFixed: true, height: 22.1, mhMm: 0 },
              { id: '0125301', isFixed: false, height: 22.5, mhMm: 0.4 },
              { id: '0125302', isFixed: false, height: 22.51, mhMm: 0.4 },
              { id: '0125303', isFixed: false, height: 22.62, mhMm: 0.5 },
              { id: '0125304', isFixed: false, height: 22.63, mhMm: 0.5 }
            ],
            observations: [
              { id: 'o1', from: 'BM01', to: '0125301', observedDhM: 0.4, routeLengthKm: 0.12 },
              { id: 'o2', from: '0125301', to: '0125302', observedDhM: 0.01, routeLengthKm: 0.01 },
              { id: 'o3', from: '0125301', to: '0125303', observedDhM: 0.12, routeLengthKm: 0.06 },
              { id: 'o4', from: '0125302', to: '0125304', observedDhM: 0.12, routeLengthKm: 0.06 },
              { id: 'o5', from: '0125303', to: '0125304', observedDhM: 0.01, routeLengthKm: 0.01 }
            ]
          })
        )
      )
    })

    expect(container.querySelector('[data-testid="tsdi-relative-precision-chart"]')).not.toBeNull()
    expect(container.textContent).toContain('铁三院 TSDI_HRSADJ 标准图式')
    expect(container.textContent).toContain('高铁 CPIII 矩形闭合环精密水准路线示意图')
    await act(async () => root.unmount())
  })

  it('triggers settlement curve fitting on explicit button click without unsolicited mount POST', async () => {
    const spy = vi.spyOn(rendererRuntimeClient, 'runtimeRequest').mockImplementation(async () => ({
      ok: true,
      status: 200,
      body: JSON.stringify({
        mode: 'settlement',
        report: {
          structureType: 'bridge-pier',
          pointEvaluations: [
            {
              pointId: 'DK125-墩08',
              structureType: 'bridge-pier',
              epochCount: 8,
              totalSpanDays: 235,
              constantLoadDays: 190,
              latestSettlementMm: 10.31,
              recentMonthlyRateMm: 0.2,
              selectedModel: {
                modelId: 'load-time-exponential',
                modelLabelZh: '荷载-时间指数曲线法（铁三院课件标准模型）',
                formulaText: 'S(t) = 10.85 * (1 - e^-0.015t)',
                finalSettlementMm: 10.85,
                postConstructionResidualMm: 0.54,
                correlationR: 0.9965,
                rmseMm: 0.08,
                curveSamples: [
                  { day: 0, fittedSettlementMm: 0 },
                  { day: 120, fittedSettlementMm: 9.1 },
                  { day: 360, fittedSettlementMm: 10.8 }
                ]
              },
              allModels: [
                {
                  modelId: 'load-time-exponential',
                  modelLabelZh: '荷载-时间指数曲线法（铁三院课件标准模型）',
                  finalSettlementMm: 10.85,
                  postConstructionResidualMm: 0.54,
                  correlationR: 0.9965
                }
              ],
              postSettlementLimitMm: 15,
              correlationPassed: true,
              postSettlementPassed: true,
              passed: true,
              verdictZh: '满足无砟轨道铺设条件'
            }
          ],
          differentialRows: [],
          qualifiedPointCount: 1,
          exceededPointCount: 0,
          overallTrackLayingReady: true,
          summaryMarkdown: '达标'
        }
      })
    }))

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    const onOpenAi = vi.fn()

    await act(async () => {
      root.render(
        createElement(HsrSpecialAnalysisPanel, {
          workspaceRoot: '/tmp/ws',
          projectId: 'p1',
          projectRevision: 1,
          projectName: '沪渝蓉高铁示范标段',
          hasDataset: false,
          runtimeReady: true,
          onOpenAi
        })
      )
    })

    // Zero unsolicited calls on mount!
    expect(spy).toHaveBeenCalledTimes(0)

    const runBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('运行高铁桥墩沉降拟合示范')
    )
    expect(runBtn).toBeDefined()
    await act(async () => {
      runBtn!.click()
    })

    expect(spy).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain('0.9965')
    expect(container.textContent).toContain('满足无砟轨道铺设条件')
    await act(async () => root.unmount())
  })
})
