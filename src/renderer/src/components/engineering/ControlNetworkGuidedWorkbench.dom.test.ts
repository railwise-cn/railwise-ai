// @vitest-environment happy-dom
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const runtimeRequest = vi.fn()

vi.mock('../../agent/runtime-client', () => ({
  rendererRuntimeClient: {
    runtimeRequest: (...args: unknown[]) => runtimeRequest(...args)
  }
}))

import { ControlNetworkGuidedWorkbench, type ControlPackageView } from './ControlNetworkGuidedWorkbench'

describe('ControlNetworkGuidedWorkbench', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    runtimeRequest.mockReset()
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('shows the one-click station merge banner when unmerged .suc files exist and walks through the 5-step pipeline', async () => {
    const samplePkg: ControlPackageView = {
      projectId: 'proj-1',
      projectFolderName: '一号线区间CPIII控制网',
      activeNetworkId: 'net-1',
      supersededNetworkIds: ['old-1', 'old-2'],
      tolerancePreset: 'cpiii-1sec',
      datumMode: 'pending',
      coordinateSystem: '工程独立坐标系（CPIII 轨道控制网）',
      verticalDatum: '1985国家高程基准',
      knownPoints: [],
      assumedPoints: [
        { id: 'xjc04', x: 1000, y: 1000 },
        { id: 's7g01', x: 1030, y: 998.2 }
      ],
      stationFiles: [
        { fileName: '0325.suc', sha256: 'a'.repeat(64), sizeBytes: 2400 },
        { fileName: 'y7.suc', sha256: 'b'.repeat(64), sizeBytes: 3100 }
      ],
      stationChecks: [
        {
          fileName: '0325.suc',
          sha256: 'a'.repeat(64),
          stationId: '0325',
          instrumentModel: 'TPS1200',
          startedAt: '2014-03-25 08:05:49Z',
          endedAt: '2014-03-25 08:14:10Z',
          observedRounds: 3,
          observedDirections: 5,
          zeroTargetId: 'xjc04',
          maxHalfRoundZeroClosureArcSec: 1.08,
          maxTwoCSpreadArcSec: 3.47,
          maxIndexSpreadArcSec: 1.12,
          maxDirectionSpreadArcSec: 1.45,
          maxDistanceSpreadMm: 0.4,
          passed: true,
          exceededChecks: [],
          targets: [
            {
              targetId: 'xjc04',
              isZeroDirection: true,
              roundsObserved: 3,
              meanDirectionRad: 0,
              meanDirectionCosaDms: '0',
              meanDirectionDisplayDms: '0°00′00.00″',
              meanHorizontalDistanceM: 35.6865,
              meanSlopeDistanceM: 35.7064,
              meanHeightDiffM: 1.193,
              meanTwoCArcSec: -3.1,
              meanIndexErrorArcSec: -5.99,
              directionSpreadArcSec: 0,
              horizontalDistanceSpreadMm: 0.3,
              passed: true
            }
          ]
        }
      ],
      candidateControlPointIds: ['xjc04', 'wc03'],
      localTopologyPoints: [
        { id: '0325', role: 'station', x: 1000, y: 1000, observedFromStations: 0, isCandidateControl: false },
        { id: 'xjc04', role: 'unknown', x: 965, y: 1000, observedFromStations: 1, isCandidateControl: true },
        { id: 'wc03', role: 'unknown', x: 1450, y: 1000, observedFromStations: 1, isCandidateControl: true }
      ],
      archiveRootRelativePath: '一号线区间CPIII控制网',
      archiveFiles: [
        {
          category: '01_原始观测数据',
          relativePath: '一号线区间CPIII控制网/01_原始观测数据/0325.suc',
          fileName: '0325.suc',
          sizeBytes: 2400,
          updatedAt: '2026-05-01T00:00:00.000Z'
        },
        {
          category: '03_外业测站检核',
          relativePath: '一号线区间CPIII控制网/03_外业测站检核/测站多测回限差检核总表.csv',
          fileName: '测站多测回限差检核总表.csv',
          sizeBytes: 1024,
          updatedAt: '2026-05-01T00:00:00.000Z'
        }
      ],
      updatedAt: '2026-05-01T00:00:00.000Z'
    }

    // 1. Render unmerged banner state first
    await act(async () => {
      root.render(
        createElement(ControlNetworkGuidedWorkbench, {
          workspaceRoot: '/tmp/ws',
          project: { id: 'proj-1', name: 'y7', revision: 1 },
          runtimeReady: true,
          pkg: null,
          unmergedStationFileCount: 17,
          unmergedStationNames: ['0325.suc', 'y7.suc', 'y8.suc'],
          network: null,
          adjustment: null,
          onChooseFolder: vi.fn(),
          onChooseFiles: vi.fn(),
          onRenameProject: vi.fn(),
          onReloadAll: vi.fn()
        })
      )
    })
    expect(container.querySelector('[data-testid="cpiii-merge-unmerged-banner"]')?.textContent).toContain(
      '一键合并全部 17 个测站组网'
    )

    // 2. Render populated package state and verify steps 1 -> 2 -> 3 -> 5
    await act(async () => {
      root.render(
        createElement(ControlNetworkGuidedWorkbench, {
          workspaceRoot: '/tmp/ws',
          project: { id: 'proj-1', name: '一号线区间CPIII控制网', revision: 2 },
          runtimeReady: true,
          pkg: samplePkg,
          unmergedStationFileCount: 0,
          unmergedStationNames: [],
          network: {
            id: 'net-1',
            revision: 1,
            networkType: 'plane-control',
            qualityStatus: 'imported',
            knownPoints: [],
            unknownPoints: [
              { id: '0325', pointClass: 'station', x: 1000, y: 1000 },
              { id: 'xjc04', pointClass: 'unknown', x: 965, y: 1000 }
            ],
            observations: [{ id: 'o1', type: 'distance', station: '0325', target: 'xjc04', value: 35.6865, unit: 'm' }]
          },
          adjustment: null,
          onChooseFolder: vi.fn(),
          onChooseFiles: vi.fn(),
          onRenameProject: vi.fn(),
          onReloadAll: vi.fn()
        })
      )
    })

    // Click Step 2
    await act(async () => {
      ;(container.querySelector('[data-testid="cpiii-step-2"]') as HTMLButtonElement).click()
    })
    expect(container.textContent).toContain('全站仪测站多测回外业限差检核')
    expect(container.textContent).toContain('3.47')

    // Click Step 3 -> verify candidate control points xjc04 and wc03 and topology SVG
    await act(async () => {
      ;(container.querySelector('[data-testid="cpiii-step-3"]') as HTMLButtonElement).click()
    })
    expect(container.querySelector('svg')).not.toBeNull()
    expect(container.textContent).toContain('xjc04')
    expect(container.textContent).toContain('wc03')
    expect(container.querySelector('[data-testid="cpiii-run-assumed-trial"]')).not.toBeNull()

    // Click Step 5 -> verify 5-folder classification
    await act(async () => {
      ;(container.querySelector('[data-testid="cpiii-step-5"]') as HTMLButtonElement).click()
    })
    expect(container.textContent).toContain('01_原始观测数据')
    expect(container.textContent).toContain('04_严密平差报告')
    expect(container.textContent).toContain('05_控制点成果表')
  })
})
