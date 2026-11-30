// @vitest-environment happy-dom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  computeCpiiiIntersectionAudit,
  PlaneNetworkDiagram,
  StandardReportCenterCard,
  type ControlPackageView
} from './control-network-workbench-parts'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

describe('CPIII Bian-Jiao Network Diagram & Standard Report Center UI', () => {
  it('renders railway-institute standard CPIII multi-station Bian-Jiao diagram with >=3-ray audit and directional fan', async () => {
    const points: Array<{ id: string; role: 'known' | 'station' | 'unknown'; x: number; y: number }> = []
    for (let i = 1; i <= 6; i += 1) {
      const tag = String(i).padStart(2, '0')
      points.push({ id: `s7g${tag}`, role: i === 1 ? 'known' : 'unknown', x: (i - 1) * 60, y: 2.2 })
      points.push({ id: `x7g${tag}`, role: i === 6 ? 'known' : 'unknown', x: (i - 1) * 60, y: -2.2 })
    }
    const edges: Array<{ from: string; to: string }> = []
    for (let s = 1; s <= 4; s += 1) {
      const stId = `0325c0${s}`
      points.push({ id: stId, role: 'station', x: s * 60 + 30, y: 0 })
      for (const p of [s, s + 1, s + 2, s + 3]) {
        if (p >= 1 && p <= 6) {
          const tag = String(p).padStart(2, '0')
          edges.push({ from: stId, to: `s7g${tag}` })
          edges.push({ from: stId, to: `x7g${tag}` })
        }
      }
    }

    const audit = computeCpiiiIntersectionAudit(points, edges)
    expect(audit.isFreeStationCpiii).toBe(true)
    // s7g03, x7g03, s7g04, x7g04 receive >= 3 observation rays
    expect(audit.qualifiedMin3RayCount).toBeGreaterThanOrEqual(4)
    expect(audit.rayStationsByPointId.get('s7g03')?.length).toBeGreaterThanOrEqual(3)

    await act(async () => {
      root.render(
        createElement(PlaneNetworkDiagram, {
          points,
          edges,
          candidateIds: new Set(['s7g01', 'x7g06'])
        })
      )
    })

    expect(container.textContent).toContain('标准 CPIII 边角交会网形图')
    expect(container.textContent).toContain('≥3条观测边达标')
    expect(container.querySelector('#cpiii-sight-arrow')).toBeTruthy()
    expect(container.textContent).toContain('上/左轨')
    expect(container.textContent).toContain('设站线')
    expect(container.textContent).toContain('下/右轨')
  })

  it('switches between 建网/复测 and 测量单位/评估单位 in StandardReportCenterCard and submits reference coordinates', async () => {
    const onGenerateStandardReport = vi.fn(async () => undefined)
    const onPreviewArchiveFile = vi.fn()
    const onAskAiReview = vi.fn()

    const mockPkg: ControlPackageView = {
      projectId: 'p1',
      projectFolderName: 'y7',
      activeNetworkId: 'n1',
      supersededNetworkIds: [],
      tolerancePreset: 'cpiii-1sec',
      datumMode: 'known-points',
      coordinateSystem: '工程独立坐标系',
      verticalDatum: '1985国家高程基准',
      knownPoints: [],
      assumedPoints: [],
      stationFiles: [],
      stationChecks: [],
      candidateControlPointIds: [],
      localTopologyPoints: [],
      reportVerdict: {
        verdict: '待复核',
        reasonsZh: ['待补充外部起算控制点'],
        reportTitle: '控制网建网测量严密平差技术总结报告'
      },
      archiveFiles: [
        {
          category: '04_严密平差报告',
          relativePath: 'y7/04_严密平差报告/y7_控制网建网测量严密平差技术总结报告.md',
          fileName: 'y7_控制网建网测量严密平差技术总结报告.md',
          sizeBytes: 4096,
          updatedAt: '2026-11-30T00:00:00Z'
        }
      ],
      updatedAt: '2026-11-30T00:00:00Z'
    }

    await act(async () => {
      root.render(
        createElement(StandardReportCenterCard, {
          projectName: 'y7',
          pkg: mockPkg,
          busy: false,
          runtimeReady: true,
          onGenerateStandardReport,
          onPreviewArchiveFile,
          onAskAiReview
        })
      )
    })

    expect(container.textContent).toContain('《控制网建网测量严密平差技术总结报告》')

    const remeasureBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('复测测量（定期复测）')
    )
    const assessBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('评估单位（第三方评估）')
    )
    await act(async () => remeasureBtn?.click())
    await act(async () => assessBtn?.click())

    expect(container.textContent).toContain('《轨道控制网复测第三方独立评估报告》')

    const generateBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('生成标准报告并在侧栏打开预览')
    )
    await act(async () => generateBtn?.click())

    expect(onGenerateStandardReport).toHaveBeenCalledWith(
      expect.objectContaining({
        reportProfile: expect.objectContaining({
          surveyStage: 're-measurement',
          reportRole: 'assessment-unit'
        }),
        openPreviewFormat: 'md'
      })
    )
  })
})
