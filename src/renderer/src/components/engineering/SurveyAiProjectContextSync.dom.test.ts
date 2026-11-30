// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import {
  getPreferredEngineeringThreadId,
  isLegacyMismatchedEngineeringThread,
  setPreferredEngineeringThreadId
} from './engineering-project-navigation'
import { useEngineeringConversationDrafts, type LiveProjectViewState } from './engineering-conversation-drafts'
import { EngineeringAiCommandCenter } from './EngineeringAiCommandCenter'
import { useChatStore } from '../../store/chat-store'
import { rendererRuntimeClient } from '../../agent/runtime-client'

describe('Survey AI right-pane project-context binding & multi-thread UI', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    await i18n.changeLanguage('zh')
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    vi.spyOn(rendererRuntimeClient, 'runtimeRequest').mockResolvedValue({
      ok: true,
      status: 200,
      body: JSON.stringify({ plan: null, cards: [], suggestions: [], skills: [] })
    })
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    useEngineeringConversationDrafts.setState({ drafts: {} })
  })

  it('detects legacy pre-import mismatched placeholder threads and remembers per-project preferred thread IDs', () => {
    const staleMonitoringThread = {
      title: 'Survey AI · 新建内业任务',
      updatedAt: '2026-11-29T06:30:04.218Z',
      messageCount: 2
    }
    expect(isLegacyMismatchedEngineeringThread(staleMonitoringThread, 'y7', '2026-11-29T19:20:34.918Z')).toBe(true)

    const freshY7Thread = {
      title: 'Survey AI · y7',
      updatedAt: '2026-11-30T06:00:00.000Z',
      messageCount: 1
    }
    expect(isLegacyMismatchedEngineeringThread(freshY7Thread, 'y7', '2026-11-29T19:20:34.918Z')).toBe(false)

    const storageMap = new Map<string, string>()
    const mockStorage = {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storageMap.set(k, v)
      },
      removeItem: (k: string) => {
        storageMap.delete(k)
      }
    }
    setPreferredEngineeringThreadId('proj_y7', 'thr_fresh_2', mockStorage)
    expect(getPreferredEngineeringThreadId('proj_y7', mockStorage)).toBe('thr_fresh_2')
  })

  it('renders bound project badge, + New Chat button, project thread switcher, step-aware actions, and active preview file status', async () => {
    const createNewSpy = vi.fn(async () => 'thr_y7_new')
    const selectThreadSpy = vi.fn(async () => undefined)
    useChatStore.setState({
      route: 'engineering',
      runtimeConnection: 'ready',
      activeThreadId: 'thr_y7_current',
      blocks: [],
      liveAssistant: '',
      busy: false,
      error: null,
      lastSeq: 1,
      threads: [
        {
          id: 'thr_y7_current',
          title: 'Survey AI · y7',
          workspace: '/ws/hsr',
          domain: 'engineering',
          projectId: 'proj_y7',
          messageCount: 0,
          updatedAt: '2026-11-30T06:10:00.000Z',
          createdAt: '2026-11-30T06:10:00.000Z'
        },
        {
          id: 'thr_y7_legacy',
          title: 'Survey AI · 新建内业任务',
          workspace: '/ws/hsr',
          domain: 'engineering',
          projectId: 'proj_y7',
          messageCount: 2,
          updatedAt: '2026-11-29T06:30:04.000Z',
          createdAt: '2026-11-29T06:29:00.000Z'
        }
      ] as never,
      createEngineeringProjectThread: createNewSpy,
      selectThread: selectThreadSpy
    })

    const liveViewState: LiveProjectViewState = {
      projectId: 'proj_y7',
      projectName: 'y7',
      taskType: 'control-network',
      stageLabel: '校核与计算',
      activeStep: 2,
      activeStepLabel: '第 2 步：测站与平差前几何检核',
      activeDomain: 'plane',
      activePreviewFilePath: 'y7/01_原始观测数据/0325.suc',
      includePreviewFileInContext: true,
      summaryBadge: '17手簿 · σ₀=±0.558 · 第三边超限25对'
    }

    await act(async () => {
      root.render(
        createElement(EngineeringAiCommandCenter, {
          workspaceRoot: '/ws/hsr',
          runtimeReady: true,
          project: {
            id: 'proj_y7',
            name: 'y7',
            taskType: 'control-network',
            monitoringType: 'control-network',
            unit: 'm',
            revision: 3,
            reportPeriod: {}
          },
          dataset: null,
          analysis: null,
          controlPackage: {
            projectId: 'proj_y7',
            projectFolderName: 'y7',
            activeNetworkId: 'net_1',
            supersededNetworkIds: [],
            tolerancePreset: 'cpiii-1sec',
            datumMode: 'assumed-minimal',
            coordinateSystem: '工程独立坐标系',
            verticalDatum: '1985国家高程基准',
            knownPoints: [],
            assumedPoints: [],
            stationFiles: [{ fileName: '0325.suc', sha256: 'abc', sizeBytes: 2600 }],
            stationChecks: [],
            candidateControlPointIds: ['xjc04', 'wc03'],
            localTopologyPoints: [],
            thirdSideCheck: {
              evaluatedPairCount: 76,
              exceededPairCount: 25,
              maxSpreadMm: 4.26,
              limitMm: 2.0,
              passed: false,
              suspectBlunders: [
                {
                  stationId: '0325c03',
                  suspectTargetId: 's7g02',
                  failedPairCount: 2,
                  maxDeviationMm: 2.56,
                  diagnosisZh: '测站 0325c03 观测目标 s7g02 在 2 组第三边余弦检核中同时超限'
                }
              ],
              rows: []
            },
            archiveFiles: [],
            updatedAt: '2026-11-30T06:00:00.000Z'
          } as never,
          liveViewState,
          onCreateProject: () => undefined,
          onImportData: () => undefined,
          onSurveyFiles: () => undefined,
          onOpenTab: () => undefined,
          onRefresh: () => undefined
        })
      )
    })

    expect(host.querySelector('[data-testid="survey-ai-bound-project-badge"]')?.textContent).toContain('y7')
    expect(host.textContent).toContain('已同步左侧项目「y7」 · 第 2 步：测站与平差前几何检核')
    expect(host.textContent).toContain('当前预览文件已纳入上下文：0325.suc')
    expect(host.textContent).toContain('诊断第三边超限 (25对)')

    const switcher = host.querySelector<HTMLSelectElement>('[data-testid="engineering-project-thread-switcher"] select')
    expect(switcher).not.toBeNull()
    expect(switcher?.options.length).toBe(2)

    const newBtn = host.querySelector<HTMLButtonElement>('[data-testid="engineering-new-project-thread"]')
    expect(newBtn).not.toBeNull()
    await act(async () => {
      newBtn!.click()
    })
    expect(createNewSpy).toHaveBeenCalledWith('proj_y7', '/ws/hsr', 'Survey AI · y7')
  })
})
