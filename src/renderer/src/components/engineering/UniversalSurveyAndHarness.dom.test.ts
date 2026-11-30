// @vitest-environment happy-dom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { useChatStore } from '../../store/chat-store'
import { EngineeringAiCommandCenter } from './EngineeringAiCommandCenter'
import { EngineeringComposer } from './EngineeringComposer'
import { EngineeringSidebarContent } from './EngineeringSidebarContent'
import { HsrSpecialAnalysisPanel } from './HsrSpecialAnalysisPanel'
import { StandardReportCenterCard } from './control-network-workbench-parts'
import { useEngineeringConversationDrafts } from './engineering-conversation-drafts'
import { ENGINEERING_SCENARIOS, ENGINEERING_SURVEY_TIERS } from './engineering-scenario-catalog'
import { ENGINEERING_PROJECT_TEMPLATES, setActiveEngineeringProject } from './engineering-project-navigation'

let capturedTimelineProps: Record<string, unknown> = {}
let capturedComposerProps: Record<string, unknown> = {}

vi.mock('./EngineeringProjectSuggestions', () => ({ EngineeringProjectSuggestions: () => null }))
vi.mock('../chat/ConversationChecklist', () => ({
  ConversationChecklist: ({ threadId }: { threadId: string }) =>
    createElement('div', { 'data-testid': 'conversation-checklist', 'data-thread-id': threadId })
}))
vi.mock('../chat/MessageTimeline', () => ({
  MessageTimeline: (props: Record<string, unknown>) => {
    capturedTimelineProps = props
    const blocks = (props.blocks as Array<{ kind: string }>) ?? []
    return createElement('div', {
      'data-testid': 'unified-message-timeline',
      'data-professional-surface': String(Boolean(props.professionalSurface)),
      'data-block-kinds': blocks.map((b) => b.kind).join(','),
      'data-live-reasoning': String(props.liveReasoning ?? ''),
      'data-has-task-activity': String(Boolean(props.taskActivity))
    })
  }
}))
vi.mock('../chat/FloatingComposer', () => ({
  FloatingComposer: (props: Record<string, unknown>) => {
    capturedComposerProps = props
    return createElement('div', {
      'data-testid': 'mock-floating-composer',
      'data-mode': String(props.mode ?? ''),
      'data-effort': String(props.composerReasoningEffort ?? ''),
      'data-replying': String(Boolean(props.replyingToQuestion))
    })
  }
}))

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  vi.clearAllMocks()
  capturedTimelineProps = {}
  capturedComposerProps = {}
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  await i18n.changeLanguage('zh-CN')
  Object.assign(window, {
    workwise: {
      runtimeRequest: vi.fn(async (path: string) => ({
        ok: true,
        status: 200,
        body: JSON.stringify(path.startsWith('/v1/engineering/ai/plans?') ? { plan: null } : { cards: [] })
      })),
      getTaskRun: vi.fn(async () => null),
      getSettings: vi.fn(async () => null)
    }
  })
  useEngineeringConversationDrafts.setState({ drafts: {} })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

describe('Universal survey scenarios & Code-parity Survey AI harness', () => {
  it('exposes all 3 engineering tiers and 12 universal scenarios across templates', () => {
    expect(ENGINEERING_SURVEY_TIERS).toHaveLength(3)
    expect(ENGINEERING_SCENARIOS).toHaveLength(12)
    expect(ENGINEERING_PROJECT_TEMPLATES).toHaveLength(12)
    const ids = new Set(ENGINEERING_PROJECT_TEMPLATES.map((t) => t.scenarioId))
    expect(ids.has('general-plane-control')).toBe(true)
    expect(ids.has('foundation-pit-slope')).toBe(true)
    expect(ids.has('highway-bridge-tunnel-control')).toBe(true)
    expect(ids.has('hsr-railway-cp')).toBe(true)
  })

  it('forwards full blocks (reasoning, tool, user_input), liveReasoning, and checklist to MessageTimeline without professionalSurface hiding', async () => {
    const workspaceRoot = '/survey-ws'
    const project = {
      id: 'proj-pit',
      name: '某大厦深基坑监测',
      taskType: 'deformation',
      taskContext: { surveyTier: 'deformation-monitoring', scenarioId: 'foundation-pit-slope', standard: 'GB 50497-2019' },
      monitoringType: 'settlement',
      unit: 'mm',
      revision: 1,
      reportPeriod: {}
    }

    useChatStore.setState({
      route: 'engineering',
      workspaceRoot,
      runtimeConnection: 'ready',
      activeThreadId: 'thr-pit',
      threads: [{ id: 'thr-pit', domain: 'engineering', projectId: project.id, workspace: workspaceRoot, updatedAt: '2026-11-30T08:00:00Z' }] as never,
      blocks: [
        { kind: 'user', id: 'u1', text: '帮我写一段 Python 脚本清洗基坑测斜原始 CSV' },
        { kind: 'reasoning', id: 'r1', text: '检查工作区 CSV 表头并生成清洗脚本' },
        { kind: 'tool', id: 't1', status: 'success', summary: 'read <workspace>/inclinometer.csv' },
        { kind: 'assistant', id: 'a1', text: '```python\nprint("ok")\n```' }
      ] as never,
      liveReasoning: '正在验证输出格式…',
      liveAssistant: '已完成清洗脚本编写。',
      busy: true,
      error: null,
      lastSeq: 1,
      composerModel: 'auto',
      refreshThreads: vi.fn(async () => undefined),
      selectThread: vi.fn(async () => undefined),
      probeRuntime: vi.fn(async () => undefined),
      openSettings: vi.fn()
    })

    await act(async () => {
      root.render(
        createElement(EngineeringAiCommandCenter, {
          workspaceRoot,
          runtimeReady: true,
          project,
          dataset: null,
          analysis: null,
          onCreateProject: () => undefined,
          onImportData: () => undefined,
          onSurveyFiles: () => undefined,
          onOpenTab: () => undefined,
          onRefresh: () => undefined
        })
      )
    })

    const timeline = container.querySelector('[data-testid="unified-message-timeline"]')!
    expect(timeline.getAttribute('data-professional-surface')).toBe('false')
    expect(timeline.getAttribute('data-block-kinds')).toBe('user,reasoning,tool,assistant')
    expect(timeline.getAttribute('data-live-reasoning')).toBe('正在验证输出格式…')
    expect(timeline.getAttribute('data-has-task-activity')).toBe('true')
    // Legacy obfuscated step fold should be gone
    expect(container.querySelector('[data-testid="engineering-process-fold"]')).toBeNull()
    expect(capturedTimelineProps.viewMode).toBe('concise')
  })

  it('defaults EngineeringComposer reasoning effort to medium and supports Plan/Agent mode switching', async () => {
    const workspaceRoot = '/survey-ws'
    const sendMessage = vi.fn(async () => true)
    useChatStore.setState({
      route: 'engineering',
      workspaceRoot,
      runtimeConnection: 'ready',
      activeThreadId: 'thr-1',
      threads: [{ id: 'thr-1', domain: 'engineering', projectId: 'proj-1', workspace: workspaceRoot }] as never,
      busy: false,
      queuedMessages: [],
      composerModel: 'auto',
      composerPickList: ['auto'],
      composerModelGroups: [],
      sendMessage,
      interrupt: vi.fn(async () => undefined),
      setComposerModel: vi.fn(),
      removeQueuedMessage: vi.fn(),
      probeRuntime: vi.fn(async () => undefined)
    })

    await act(async () => {
      root.render(
        createElement(EngineeringComposer, {
          workspaceRoot,
          projectId: 'proj-1',
          ready: true,
          threadId: 'thr-1',
          onSurveyFiles: () => undefined
        })
      )
    })

    const el = container.querySelector('[data-testid="mock-floating-composer"]')!
    expect(el.getAttribute('data-effort')).toBe('medium')
    expect(el.getAttribute('data-mode')).toBe('agent')

    await act(async () => {
      ;(capturedComposerProps.setMode as (m: 'agent' | 'plan') => void)('plan')
      ;(capturedComposerProps.setInput as (v: string) => void)('请先规划平差与复核方案')
    })
    expect(container.querySelector('[data-testid="mock-floating-composer"]')?.getAttribute('data-mode')).toBe('plan')

    await act(async () => {
      ;(capturedComposerProps.onSend as () => void)()
    })
    expect(sendMessage).toHaveBeenCalledWith(
      '请先规划平差与复核方案',
      'plan',
      expect.objectContaining({ reasoningEffort: 'medium' })
    )
  })

  it('forwards pending approval blocks and activeControls to Survey AI timeline without dropping them', async () => {
    const workspaceRoot = '/survey-ws'
    useChatStore.setState({
      route: 'engineering',
      workspaceRoot,
      runtimeConnection: 'ready',
      activeThreadId: 'thr-appr',
      threads: [{ id: 'thr-appr', domain: 'engineering', projectId: 'proj-1', workspace: workspaceRoot }] as never,
      blocks: [
        { kind: 'user', id: 'u1', text: '报告呢？' },
        { kind: 'assistant', id: 'a1', text: '我现在把报告初稿写出来。' },
        {
          kind: 'approval',
          id: 'approval-appr_write_1',
          approvalId: 'appr_write_1',
          toolName: 'write',
          summary: 'Run write\nTarget: <workspace>/y7/04_严密平差报告/技术报告初稿.md',
          status: 'pending'
        }
      ] as never,
      liveReasoning: '',
      liveAssistant: '',
      busy: true
    })

    await act(async () => {
      root.render(
        createElement(EngineeringAiCommandCenter, {
          workspaceRoot,
          runtimeReady: true,
          project: {
            id: 'proj-1',
            name: 'y7',
            taskType: 'control-network',
            taskContext: { scenarioId: 'hsr-railway-cp', surveyTier: 'control-datum', standard: 'TB 10601-2009' },
            monitoringType: 'control-network',
            unit: 'mm',
            revision: 1,
            reportPeriod: {}
          },
          dataset: null,
          analysis: null,
          onCreateProject: () => undefined,
          onImportData: () => undefined,
          onSurveyFiles: () => undefined,
          onOpenTab: () => undefined,
          onRefresh: () => undefined
        })
      )
    })

    const timeline = container.querySelector('[data-testid="unified-message-timeline"]')!
    expect(timeline.getAttribute('data-block-kinds')).toBe('user,assistant,approval')
    expect(Array.isArray(capturedTimelineProps.activeControls)).toBe(true)
    expect((capturedTimelineProps.activeControls as Array<{ kind: string; approvalId?: string }>).some(
      (item) => item.kind === 'approval' && item.approvalId === 'appr_write_1'
    )).toBe(true)
  })

  it('distinguishes multiple Survey AI project sub-threads in the sidebar and highlights the active one', async () => {
    const workspaceRoot = '/survey-ws'
    const project = {
      id: 'proj-y7',
      name: 'y7',
      taskType: 'control-network',
      monitoringType: 'control-network',
      unit: 'm',
      workspace: workspaceRoot,
      revision: 3,
      updatedAt: '2026-11-30T13:50:00Z'
    }
    ;(window.workwise.runtimeRequest as ReturnType<typeof vi.fn>).mockImplementation(async (reqPath: string) => {
      if (reqPath === '/v1/engineering/projects') {
        return { ok: true, status: 200, body: JSON.stringify({ projects: [project] }) }
      }
      return { ok: true, status: 200, body: JSON.stringify({}) }
    })

    useChatStore.setState({
      route: 'engineering',
      workspaceRoot,
      runtimeConnection: 'ready',
      activeThreadId: 'thr-y7-1',
      threads: [
        {
          id: 'thr-y7-1',
          title: 'Survey AI · y7',
          domain: 'engineering',
          projectId: project.id,
          workspace: workspaceRoot,
          messageCount: 5,
          updatedAt: '2026-11-30T13:50:00Z'
        },
        {
          id: 'thr-y7-2',
          title: 'Survey AI · 新建内业任务',
          domain: 'engineering',
          projectId: project.id,
          workspace: workspaceRoot,
          messageCount: 3,
          updatedAt: '2026-11-29T11:20:00Z'
        }
      ] as never,
      refreshThreads: vi.fn(async () => undefined),
      selectThread: vi.fn(async () => undefined),
      setRoute: vi.fn()
    })

    setActiveEngineeringProject(project.id)

    await act(async () => {
      root.render(createElement(EngineeringSidebarContent, { workspaceRoot, runtimeReady: true }))
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })

    const threadList = container.querySelector('[data-testid="engineering-sidebar-project-threads"]')
    expect(threadList).not.toBeNull()
    const buttons = [...threadList!.querySelectorAll('button')]
    expect(buttons).toHaveLength(2)
    expect(buttons[0].textContent).toContain('会话 #1')
    expect(buttons[0].textContent).toContain('5条')
    expect(buttons[0].getAttribute('aria-current')).toBe('page')
    expect(buttons[0].className).toContain('text-accent')
    expect(buttons[1].textContent).toContain('新建内业任务')
    expect(buttons[1].textContent).toContain('3条')
    expect(buttons[1].getAttribute('aria-current')).toBeNull()
    expect(threadList!.textContent).not.toContain('继续对话')
  })

  it('wires non-noop onPlanCommand, onOpenPlan, and onBuildPlan in Survey AI harness (Gap #7a)', async () => {
    const workspaceRoot = '/survey-ws'
    const sendMessage = vi.fn(async () => true)
    useChatStore.setState({
      route: 'engineering',
      workspaceRoot,
      runtimeConnection: 'ready',
      activeThreadId: 'thr-plan',
      threads: [{ id: 'thr-plan', domain: 'engineering', projectId: 'proj-p', workspace: workspaceRoot }] as never,
      blocks: [{ kind: 'user', id: 'u1', text: '规划一下方案' }] as never,
      liveReasoning: '',
      liveAssistant: '',
      busy: false,
      sendMessage
    })

    await act(async () => {
      root.render(
        createElement(EngineeringAiCommandCenter, {
          workspaceRoot,
          runtimeReady: true,
          project: {
            id: 'proj-p',
            name: '市政导线控制网',
            taskType: 'traverse-network',
            taskContext: { scenarioId: 'general-plane-control', surveyTier: 'control-datum', standard: 'GB 50026-2020' },
            monitoringType: 'displacement',
            unit: 'm',
            revision: 1,
            reportPeriod: {}
          },
          dataset: null,
          analysis: null,
          onCreateProject: () => undefined,
          onImportData: () => undefined,
          onSurveyFiles: () => undefined,
          onOpenTab: () => undefined,
          onRefresh: () => undefined
        })
      )
    })

    expect(typeof capturedTimelineProps.onBuildPlan).toBe('function')
    expect(typeof capturedTimelineProps.onOpenPlan).toBe('function')
    await act(async () => {
      ;(capturedTimelineProps.onBuildPlan as () => void)()
    })
    expect(sendMessage).toHaveBeenCalledWith(
      expect.any(String),
      'agent',
      expect.objectContaining({ displayText: '开始按计划执行' })
    )

    // Toggle Plan mode via onPlanCommand in EngineeringComposer
    expect(container.querySelector('[data-testid="mock-floating-composer"]')?.getAttribute('data-mode')).toBe('agent')
    await act(async () => {
      ;(capturedComposerProps.onPlanCommand as () => void)()
    })
    expect(container.querySelector('[data-testid="mock-floating-composer"]')?.getAttribute('data-mode')).toBe('plan')
  })

  it('matches non-HSR network diagram and leveling loop PNGs in StandardReportCenterCard (Gap #4 & #8)', async () => {
    const onPreview = vi.fn()
    await act(async () => {
      root.render(
        createElement(StandardReportCenterCard, {
          projectName: '市政导线网',
          pkg: {
            archiveFiles: [
              { category: '04_严密平差报告', fileName: '市政导线网_控制网平差网形与误差椭圆图.png', relativePath: '市政导线网/04_严密平差报告/市政导线网_控制网平差网形与误差椭圆图.png', sizeBytes: 1200 },
              { category: '04_严密平差报告', fileName: '高程水准网闭合环示意图.png', relativePath: '市政导线网/04_严密平差报告/高程水准网闭合环示意图.png', sizeBytes: 1200 }
            ],
            stationFiles: [],
            stationChecks: [],
            knownPoints: [],
            candidateControlPointIds: []
          } as never,
          busy: false,
          runtimeReady: true,
          isHsrCpiii: false,
          onGenerateStandardReport: vi.fn(async () => undefined),
          onPreviewArchiveFile: onPreview,
          onAskAiReview: vi.fn()
        })
      )
    })

    expect(container.textContent).toContain('工程测量规范报告引擎')
    expect(container.textContent).not.toContain('铁路/城轨规范报告引擎')
    const netBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('预览控制网网形图'))
    const lvlBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('预览高程闭合环图'))
    expect(netBtn).toBeDefined()
    expect(lvlBtn).toBeDefined()
    await act(async () => {
      netBtn!.click()
      lvlBtn!.click()
    })
    expect(onPreview).toHaveBeenCalledWith('市政导线网/04_严密平差报告/市政导线网_控制网平差网形与误差椭圆图.png')
    expect(onPreview).toHaveBeenCalledWith('市政导线网/04_严密平差报告/高程水准网闭合环示意图.png')
  })

  it('forwards selected standards in HsrSpecialAnalysisPanel, renders observed dots, and colors DSMS Alarm I in rose (Gap #6)', async () => {
    const runtimeMock = window.workwise.runtimeRequest as ReturnType<typeof vi.fn>
    const postedBodies: Array<Record<string, unknown>> = []
    runtimeMock.mockImplementation(async (_path: string, _method?: string, body?: string) => {
      const parsed = body ? (JSON.parse(body) as Record<string, unknown>) : {}
      postedBodies.push(parsed)
      if (parsed.mode === 'settlement') {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            mode: 'settlement',
            report: {
              structureType: 'bridge-pier',
              pointEvaluations: [
                {
                  pointId: 'P01',
                  structureType: 'bridge-pier',
                  epochCount: 3,
                  totalSpanDays: 100,
                  constantLoadDays: 80,
                  latestSettlementMm: 10,
                  recentMonthlyRateMm: 0.5,
                  observedSamples: [
                    { day: 0, settlementMm: 0, loadRatio: 0.6 },
                    { day: 50, settlementMm: 6.5, loadRatio: 1.0 },
                    { day: 100, settlementMm: 10.0, loadRatio: 1.0 }
                  ],
                  selectedModel: {
                    modelId: 'hyperbolic',
                    modelLabelZh: '双曲线法',
                    formulaText: 'S(t)=...',
                    finalSettlementMm: 14,
                    postConstructionResidualMm: 4,
                    correlationR: 0.96,
                    rmseMm: 0.1,
                    curveSamples: [
                      { day: 0, fittedSettlementMm: 0 },
                      { day: 100, fittedSettlementMm: 10 },
                      { day: 200, fittedSettlementMm: 12.5 }
                    ]
                  },
                  allModels: [
                    { modelId: 'hyperbolic', modelLabelZh: '双曲线法', finalSettlementMm: 14, postConstructionResidualMm: 4, correlationR: 0.96 }
                  ],
                  postSettlementLimitMm: 20,
                  correlationLimitR: 0.9,
                  correlationPassed: true,
                  postSettlementPassed: true,
                  passed: true,
                  verdictZh: '满足地基沉降稳定控制条件'
                }
              ],
              differentialRows: [],
              qualifiedPointCount: 1,
              exceededPointCount: 0,
              overallTrackLayingReady: true,
              summaryMarkdown: 'summary'
            }
          })
        }
      }
      if (parsed.mode === 'tunnel-saa') {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            mode: 'tunnel-saa',
            saaResult: {
              sectionName: 'K1+100',
              segmentLengthM: 0.5,
              segmentCount: 4,
              epochLabel: 'E1',
              crownNodeIndex: 2,
              crownSettlementMm: 12,
              waistConvergenceMm: 8,
              maxRadialInwardMm: 12,
              alertLevel: 'alarm-i',
              summaryZh: '按 GB/T 50308 判定为报警',
              nodes: [
                { nodeIndex: 0, designX: -5, designZ: 0, currentX: -5, currentZ: 0, dxMm: 0, dzMm: 0, radialInwardMm: 0 },
                { nodeIndex: 1, designX: 0, designZ: 5, currentX: 0, currentZ: 4.98, dxMm: 0, dzMm: -20, radialInwardMm: 20 }
              ]
            },
            dsmsResult: {
              chordName: 'K1+100',
              cumulativeConvergenceMm: 45,
              dailyRateMmPerDay: 4.2,
              accelerationMmPerDay2: 0.2,
              ultimateAllowanceMm: 60,
              managementTier: 'I-停工加固',
              adviceZh: '立即暂停掘进'
            }
          })
        }
      }
      return { ok: true, status: 200, body: JSON.stringify({}) }
    })

    await act(async () => {
      root.render(
        createElement(HsrSpecialAnalysisPanel, {
          workspaceRoot: '/survey-ws',
          projectId: 'proj-spec',
          projectRevision: 1,
          projectName: '深基坑监测',
          hasDataset: false,
          runtimeReady: true,
          onOpenAi: vi.fn()
        })
      )
    })

    // Run settlement -> verifies settlementStandard sent + observed scatter dots rendered
    const runSettleBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('运行多模型沉降回归示范'))!
    await act(async () => {
      runSettleBtn.click()
    })
    expect(postedBodies[0]?.settlementStandard).toBe('building-jgj8')
    expect(container.querySelectorAll('[data-testid="settlement-observed-dot"]').length).toBe(3)
    expect(container.textContent).toContain('稳定性限差判定')

    // Switch to Tunnel SAA tab -> verifies tunnelStandard sent + DSMS Alarm I colored rose!
    const tunnelTab = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('隧道断面'))!
    await act(async () => {
      tunnelTab.click()
    })
    const runTunnelBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('重构 SAA'))!
    await act(async () => {
      runTunnelBtn.click()
    })
    expect(postedBodies[1]?.tunnelStandard).toBe('highway-jtg')
    const tierBadge = container.querySelector('[data-testid="dsms-tier-badge"]')!
    expect(tierBadge.textContent).toContain('I-停工加固')
    expect(tierBadge.className).toContain('bg-rose-100')
  })
})
