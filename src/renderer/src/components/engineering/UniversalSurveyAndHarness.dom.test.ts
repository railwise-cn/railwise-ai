// @vitest-environment happy-dom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { useChatStore } from '../../store/chat-store'
import { EngineeringAiCommandCenter } from './EngineeringAiCommandCenter'
import { EngineeringComposer } from './EngineeringComposer'
import { EngineeringSidebarContent } from './EngineeringSidebarContent'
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
})
