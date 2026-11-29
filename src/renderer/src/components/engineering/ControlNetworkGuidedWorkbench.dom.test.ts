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

  it('switches between plane and leveling networks, displays per-km mu, and triggers 1-click AI outlier stripping & datum relaxation', async () => {
    runtimeRequest.mockResolvedValue({ ok: true, status: 200, body: JSON.stringify({ ok: true }) })
    const dualPkg: ControlPackageView = {
      projectId: 'proj-dual',
      projectFolderName: '二号线平高双控网工程',
      activeNetworkId: 'net-dual',
      supersededNetworkIds: [],
      tolerancePreset: 'cpiii-1sec',
      datumMode: 'known-points',
      coordinateSystem: 'CGCS2000',
      verticalDatum: '1985国家高程基准',
      knownPoints: [{ id: 'CP1', x: 1000, y: 2000 }],
      assumedPoints: [],
      stationFiles: [{ fileName: 'level.in1', sha256: 'c'.repeat(64), sizeBytes: 512 }],
      stationChecks: [],
      candidateControlPointIds: [],
      localTopologyPoints: [],
      detectedFormats: ['科傻平面控制网 (.in2)', '科傻高程/水准控制网 (.in1)'],
      activeDomain: 'plane',
      hasPlaneNetwork: true,
      hasHeightNetwork: true,
      planeSolution: {
        converged: true,
        datumMode: 'fixed',
        gradePreset: 'cpiii-1sec',
        hvceEnabled: true,
        robustIgg3Enabled: false,
        iterations: 3,
        observationCount: 16,
        unknownParameterCount: 8,
        unknownPointCount: 3,
        stationOrientationCount: 2,
        degreesOfFreedom: 8,
        pvv: 7.4,
        sigma0: 0.96,
        directionSigmaArcSecUsed: 1.0,
        distanceFixedMmUsed: 1.0,
        distancePpmUsed: 1.2,
        hvceHistory: [],
        closures: [],
        points: [
          {
            id: 'CP1',
            role: 'known',
            isFixed: true,
            approxX: 1000,
            approxY: 2000,
            x: 1000,
            y: 2000,
            dxMm: 0,
            dyMm: 0,
            mxMm: 0,
            myMm: 0,
            mpMm: 0,
            ellipseMajorMm: 0,
            ellipseMinorMm: 0,
            ellipseAzimuthDeg: 0
          },
          {
            id: 'P1',
            role: 'unknown',
            isFixed: false,
            approxX: 1100,
            approxY: 2050,
            x: 1100.001,
            y: 2050.002,
            dxMm: 1.0,
            dyMm: 2.0,
            mxMm: 0.55,
            myMm: 0.62,
            mpMm: 0.83,
            ellipseMajorMm: 0.68,
            ellipseMinorMm: 0.48,
            ellipseAzimuthDeg: 35.0
          }
        ],
        stationOrientations: [],
        observations: [],
        relativeEdges: [
          {
            from: 'CP1',
            to: 'P1',
            distanceM: 111.8034,
            azimuthDeg: 26.565,
            azimuthDms: '26°33′54.18″',
            mdxMm: 0.55,
            mdyMm: 0.62,
            mdpMm: 0.83,
            msMm: 0.61,
            relativePrecisionDenom: 183000,
            mAlphaArcSec: 1.12,
            relEllipseMajorMm: 0.68,
            relEllipseMinorMm: 0.48,
            relEllipseAzimuthDeg: 35.0
          }
        ],
        weakestPoint: { id: 'P1', mpMm: 0.83, limitMm: 10, passed: true },
        weakestAdjacentPair: { from: 'CP1', to: 'P1', mdpMm: 0.83, limitMm: 1.0, passed: true },
        weakestRelativeEdge: { from: 'CP1', to: 'P1', denom: 183000, limitDenom: 50000, passed: true },
        outlierCount: 0
      },
      heightSolution: {
        datumMode: 'fixed',
        weightingMode: 'route-length-km',
        gradePreset: 'leveling-grade-2',
        robustIgg3Enabled: false,
        observationCount: 4,
        unknownPointCount: 2,
        degreesOfFreedom: 2,
        totalRouteLengthKm: 1.85,
        totalStationCount: 24,
        pvv: 1.28,
        unitWeightMuMm: 0.8,
        unitWeightLabel: 'mm/√km',
        accidentalPerKmMm: 0.42,
        closures: [
          {
            id: 'loop-1',
            kind: 'closed-loop',
            label: '闭合水准环 #1 (BM1 → H1 → BM1)',
            pointChain: ['BM1', 'H1', 'BM1'],
            lengthKm: 1.85,
            stationCount: 24,
            closureMm: 1.15,
            limitMm: 5.44,
            passed: true
          }
        ],
        points: [
          { id: 'BM1', isFixed: true, approxH: 20, height: 20, dhMm: 0, mhMm: 0 },
          { id: 'H1', isFixed: false, approxH: 21.25, height: 21.25042, dhMm: 0.42, mhMm: 0.56 }
        ],
        observations: [
          {
            id: 'h-1',
            from: 'BM1',
            to: 'H1',
            observedDhM: 1.2508,
            adjustedDhM: 1.25042,
            residualMm: -0.38,
            routeLengthKm: 0.9,
            stationCount: 12,
            weight: 1.11,
            redundancy: 0.5,
            baardaW: 0.65,
            mdbMm: 2.3,
            adjustedDhSigmaMm: 0.56,
            iggWeightFactor: 1,
            outlier: false
          }
        ],
        weakestPoint: { id: 'H1', mhMm: 0.56, limitMm: 2.0, passed: true },
        outlierCount: 0
      },
      smartDiagnostics: {
        generatedAt: '2026-06-01T00:00:00Z',
        chiefEngineerSummaryZh: '检出 1 项棱镜常数疑似粗差及 1 个疑似沉降水准起算点。',
        outlierSimulations: [
          {
            observationId: 'obs-bad-1',
            networkDomain: 'plane',
            station: 'P1',
            target: 'P2',
            obsType: '平距 S',
            residualDisplay: '-19.50 mm',
            baardaW: 6.4,
            redundancy: 0.65,
            sigma0Before: 4.8,
            sigma0After: 0.85,
            improvementPercent: 82.3,
            suspectedFieldCauseZh: '圆棱镜常数差（30 mm）',
            actionSummaryZh: '剥离「P1 → P2」后 σ₀ 降至 0.850'
          }
        ],
        datumStability: [
          {
            pointId: 'BM2',
            networkDomain: 'height',
            apparentShiftMm: 7.5,
            apparentDhMm: -7.5,
            sigma0WithPoint: 4.2,
            sigma0Relaxed: 0.6,
            threshold2Sqrt2M0Mm: 1.8,
            status: 'unstable',
            statusLabelZh: '疑似沉降/位移失稳',
            adviceZh: '检出水准起算点 BM2 疑似下沉 -7.50 mm'
          }
        ],
        weakZones: []
      },
      archiveFiles: [],
      updatedAt: '2026-06-01T00:00:00Z'
    }

    const onReloadAll = vi.fn().mockResolvedValue(undefined)
    await act(async () => {
      root.render(
        createElement(ControlNetworkGuidedWorkbench, {
          workspaceRoot: '/tmp/ws',
          project: { id: 'proj-dual', name: '二号线平高双控网工程', revision: 1 },
          runtimeReady: true,
          pkg: dualPkg,
          unmergedStationFileCount: 0,
          unmergedStationNames: [],
          network: null,
          adjustment: null,
          onChooseFolder: vi.fn(),
          onChooseFiles: vi.fn(),
          onRenameProject: vi.fn(),
          onReloadAll
        })
      )
    })

    // Step 4 auto-opens when solved; verify Plane KPIs (1:183000) & AI Smart Diagnostics
    expect(container.textContent).toContain('1 : 183000')
    expect(container.querySelector('[data-testid="survey-smart-diagnostics-panel"]')?.textContent).toContain(
      '圆棱镜常数差（30 mm）'
    )

    // Click 1-click AI outlier strip button
    await act(async () => {
      ;(container.querySelector('[data-testid="ai-strip-outlier-obs-bad-1"]') as HTMLButtonElement).click()
    })
    expect(runtimeRequest).toHaveBeenCalledWith(
      '/v1/engineering/survey/projects/proj-dual/package/configure',
      'POST',
      expect.stringContaining('"obs-bad-1"')
    )

    // Switch to Height / Leveling domain -> verify per-km mu (mm/√km) & H1 5-decimal elevation
    await act(async () => {
      ;(container.querySelector('[data-testid="dual-domain-height"]') as HTMLButtonElement).click()
    })
    expect(container.textContent).toContain('mm/√km')
    expect(container.textContent).toContain('21.25042')
  })
})
