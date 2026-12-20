import { beforeEach, describe, expect, it, vi } from 'vitest'
import { applyLiveUsageDelta } from './live-usage-projection'
import type { NormalizedThread } from '../agent/types'
import type {
  ChatState,
  ChatStoreGet,
  ChatStoreSet,
  GuiDesignMessageContext,
  GuiPlanMessageContext
} from './chat-store-types'
import { defaultManagedRuntimeSettings, type WorkWiseSettingsV2 } from '@shared/app-settings'
import { rendererRuntimeClient } from '../agent/runtime-client'
import { DEEPSEEK_VISION_MODEL_ID } from '../lib/attachment-aware-model'
import i18n from '../i18n'

const registryMock = vi.hoisted(() => ({
  getProvider: vi.fn()
}))

vi.mock('../agent/registry', () => ({
  getProvider: registryMock.getProvider
}))

import { createThreadActions } from './chat-store-thread-actions'
import { buildThreadEventSink } from './chat-store-runtime'
import { dispatchRuntimeEvent } from '../agent/runtime-mapper'
import type { CoreRuntimeEventJson } from '../agent/runtime-contract'
import { clearBusyWatchdog } from './chat-store-schedulers'

function thread(id: string): NormalizedThread {
  return {
    id,
    title: id,
    updatedAt: '2026-06-09T00:00:00.000Z',
    model: 'deepseek-v4-pro',
    mode: 'agent',
    workspace: '/workspace/workwise',
    status: 'running'
  }
}

function buildHarness(): {
  actions: ReturnType<typeof createThreadActions>
  state: ChatState
  set: ChatStoreSet
  get: ChatStoreGet
} {
  let state: ChatState
  state = {
    activeThreadId: 'thr_existing',
    blocks: [],
    busy: true,
    clawChannels: [],
    composerModel: '',
    composerModelGroups: [],
    error: 'previous error',
    queuedMessages: [],
    recoverActiveTurn: vi.fn(async () => true),
    route: 'chat',
    runtimeConnection: 'ready',
    threads: [thread('thr_existing')]
  } as unknown as ChatState

  const set: ChatStoreSet = (partial) => {
    const update = typeof partial === 'function' ? partial(state) : partial
    Object.assign(state, update)
  }
  const get: ChatStoreGet = () => state
  const actions = createThreadActions({
    set,
    get,
    sseAbortRef: { current: null }
  })
  state.sendMessage = actions.sendMessage
  return { actions, state, set, get }
}

describe('chat-store-thread-actions queued messages', () => {
  it('pins provider identity at enqueue time for explicit and default selections', async () => {
    const settings = { agents: { kun: { ...defaultManagedRuntimeSettings(), providerId: 'provider-a' } }, provider: { providers: [{ id: 'provider-a', name: 'A', baseUrl: 'http://127.0.0.1:1/v1', apiKey: '', endpointFormat: 'chat_completions', models: ['shared-model'] }], baseUrl: 'http://127.0.0.1:1/v1', apiKey: '' } } as unknown as WorkWiseSettingsV2
    vi.spyOn(rendererRuntimeClient, 'getSettings').mockResolvedValue(settings)
    const { actions, state } = buildHarness()
    state.composerModel = 'shared-model'
    state.composerProviderId = 'provider-b'
    expect(await actions.sendMessage('explicit', 'agent', { reasoningEffort: 'off' })).toBe(true)
    state.composerProviderId = undefined
    expect(await actions.sendMessage('default', 'agent')).toBe(true)
    state.composerProviderId = 'provider-c'
    expect(state.queuedMessages).toMatchObject([
      { text: 'explicit', model: 'shared-model', providerId: 'provider-b', reasoningEffort: 'off' },
      { text: 'default', model: 'shared-model', providerId: 'provider-a' }
    ])
    expect(await actions.sendMessage('explicit', 'agent', { queued: state.queuedMessages[0] })).toBe(true)
    expect(state.queuedMessages.at(-1)).toMatchObject({ providerId: 'provider-b', model: 'shared-model' })
  })
  beforeEach(() => {
    registryMock.getProvider.mockReset()
    registryMock.getProvider.mockReturnValue({})
    vi.restoreAllMocks()
  })

  it('preserves the saved legacy model and provider identity shown by the picker', async () => {
    const { actions, state } = buildHarness()
    state.composerModel = 'deepseek-v4-pro'
    state.composerProviderId = 'deepseek'

    expect(await actions.sendMessage('saved selection', 'agent')).toBe(true)
    expect(state.queuedMessages).toMatchObject([
      { text: 'saved selection', model: 'deepseek-v4-pro', providerId: 'deepseek' }
    ])
  })

  it('passes the composer provider identity to the review action', async () => {
    const reviewThread = vi.fn(async () => ({ threadId: 'thr_existing', turnId: 'turn_review', reviewItemId: 'review_item' }))
    registryMock.getProvider.mockReturnValue({ reviewThread, subscribeThreadEvents: vi.fn(async () => undefined) })
    const { actions, state } = buildHarness()
    state.busy = false
    state.composerModel = 'shared-model'
    state.composerProviderId = 'compatible-b'
    state.lastSeq = 0
    state.refreshThreads = vi.fn(async () => undefined)
    const target = { kind: 'custom' as const, instructions: 'Review synthetic input.' }
    await expect(actions.reviewActiveThread(target)).resolves.toBe(true)
    expect(reviewThread).toHaveBeenCalledWith('thr_existing', target, { model: 'shared-model', providerId: 'compatible-b' })
  })

  it('stores the resolved vision model on queued auto image messages', async () => {
    vi.spyOn(rendererRuntimeClient, 'getSettings').mockResolvedValue({
      agents: {
        kun: {
          ...defaultManagedRuntimeSettings(),
          providerId: 'third-party'
        }
      },
      provider: {
        apiKey: '',
        baseUrl: 'https://third-party.example/v1',
        providers: [{
          id: 'third-party',
          name: 'Third Party',
          apiKey: 'sk-test',
          baseUrl: 'https://third-party.example/v1',
          endpointFormat: 'chat_completions',
          models: [DEEPSEEK_VISION_MODEL_ID]
        }]
      }
    } as unknown as WorkWiseSettingsV2)
    const { actions, state } = buildHarness()
    state.composerModel = 'auto'

    await expect(actions.sendMessage('describe this', 'agent', {
      attachmentIds: ['att_image'],
      attachments: [{ id: 'att_image', kind: 'image', mimeType: 'image/png' }]
    })).resolves.toBe(true)

    expect(state.queuedMessages).toEqual([
      expect.objectContaining({
        text: 'describe this',
        model: DEEPSEEK_VISION_MODEL_ID,
        attachmentIds: ['att_image']
      })
    ])
  })

  it('does not queue a default-auto image message when the active provider is unconfirmed', async () => {
    vi.spyOn(rendererRuntimeClient, 'getSettings').mockResolvedValue({
      agents: {
        kun: {
          ...defaultManagedRuntimeSettings(),
          providerId: 'deepseek',
          baseUrl: 'https://third-party.example/v1'
        }
      },
      provider: {
        apiKey: '',
        baseUrl: 'https://third-party.example/v1',
        providers: []
      }
    } as unknown as WorkWiseSettingsV2)
    const { actions, state } = buildHarness()
    state.composerModel = ''

    await expect(actions.sendMessage('describe this', 'agent', {
      attachmentIds: ['att_image'],
      attachments: [{ id: 'att_image', kind: 'image', mimeType: 'image/png' }]
    })).resolves.toBe(false)

    expect(state.queuedMessages).toEqual([])
    expect(state.error).toContain('The selected model provider is unavailable')
  })

  it('returns a recoverable failure when image routing settings cannot be read', async () => {
    vi.spyOn(rendererRuntimeClient, 'getSettings').mockRejectedValue(new Error('settings unavailable'))
    const { actions, state } = buildHarness()
    state.composerModel = 'auto'

    await expect(actions.sendMessage('describe this', 'agent', {
      attachmentIds: ['att_image'],
      attachments: [{ id: 'att_image', kind: 'image', mimeType: 'image/png' }]
    })).resolves.toBe(false)

    expect(state.queuedMessages).toEqual([])
    expect(state.error).toBe(i18n.t('common:runtimeRequestFailed'))
  })

  it('routes the default empty composer selection as auto for a non-busy image send', async () => {
    vi.spyOn(rendererRuntimeClient, 'getSettings').mockResolvedValue({
      workspaceRoot: '/workspace/workwise',
      agents: {
        kun: {
          ...defaultManagedRuntimeSettings(),
          providerId: 'third-party'
        }
      },
      provider: {
        apiKey: '',
        baseUrl: 'https://third-party.example/v1',
        providers: [{
          id: 'third-party',
          name: 'Third Party',
          apiKey: 'sk-test',
          baseUrl: 'https://third-party.example/v1',
          endpointFormat: 'chat_completions',
          models: [DEEPSEEK_VISION_MODEL_ID]
        }]
      }
    } as unknown as WorkWiseSettingsV2)
    const sendUserMessage = vi.fn(async () => ({
      turnId: 'turn_image',
      userMessageItemId: 'item_image_user'
    }))
    registryMock.getProvider.mockReturnValue({
      sendUserMessage,
      subscribeThreadEvents: vi.fn(async () => undefined)
    })
    const { actions, state } = buildHarness()
    state.busy = false
    state.composerModel = ''
    state.lastSeq = 0
    state.currentTurnId = null
    state.currentTurnUserId = null
    state.turnStartedAtByUserId = {}
    state.turnDurationByUserId = {}
    state.turnReasoningFirstAtByUserId = {}
    state.turnReasoningLastAtByUserId = {}
    state.refreshThreads = vi.fn(async () => undefined)

    await expect(actions.sendMessage('describe this GIF', 'agent', {
      attachmentIds: ['att_gif'],
      attachments: [{ id: 'att_gif', kind: 'image', mimeType: 'image/gif' }]
    })).resolves.toBe(true)

    expect(sendUserMessage).toHaveBeenCalledWith(
      'thr_existing',
      expect.any(String),
      expect.objectContaining({
        model: DEEPSEEK_VISION_MODEL_ID,
        attachmentIds: ['att_gif']
      })
    )
  })

  it('does not queue GUI plan messages while another turn is active', async () => {
    const { actions, state } = buildHarness()
    const guiPlan: GuiPlanMessageContext = {
      operation: 'draft',
      workspaceRoot: '/workspace/workwise',
      relativePath: '.workwise/plans/feature.md',
      planId: 'plan-1',
      sourceRequest: 'feature'
    }

    await expect(actions.sendMessage('prompt one', 'plan', {
      displayText: 'Generate implementation plan',
      guiPlan
    })).resolves.toBe(false)

    expect(state.queuedMessages).toHaveLength(0)
    expect(state.error).toBeTruthy()
  })

  it('does not queue stale GUI Design messages while another turn is active', async () => {
    const { actions, state } = buildHarness()
    const guiDesign: GuiDesignMessageContext = {
      workspaceRoot: '/workspace/workwise',
      documentId: 'design-1',
      pageId: 'page-1',
      expectedRevision: 3
    }

    await expect(actions.sendMessage('internal canvas prompt', 'agent', {
      displayText: '把标题改成绿色',
      guiDesign
    })).resolves.toBe(false)

    expect(state.queuedMessages).toHaveLength(0)
    expect(state.error).toBeTruthy()
  })

  it('removes stale queued GUI plan messages before draining normal queued messages', async () => {
    const { actions, state } = buildHarness()
    const sendMessage = vi.fn(async (_text, _mode, overrides) => {
      state.queuedMessages = state.queuedMessages.filter((message) => message.id !== overrides?.queued?.id)
      return true
    })
    state.busy = false
    state.sendMessage = sendMessage as unknown as ChatState['sendMessage']
    state.queuedMessages = [
      {
        id: 'q-plan',
        text: 'internal plan prompt',
        mode: 'plan',
        guiPlan: {
          operation: 'draft',
          workspaceRoot: '/workspace/workwise',
          relativePath: '.workwise/plans/one.md',
          planId: 'plan-1'
        }
      },
      {
        id: 'q-user',
        text: 'normal follow-up',
        mode: 'agent'
      }
    ]

    await actions.drainQueuedMessages()

    expect(state.queuedMessages).toEqual([])
    expect(sendMessage).toHaveBeenCalledWith('normal follow-up', 'agent', {
      queued: expect.objectContaining({ id: 'q-user' })
    })
  })
})

describe('chat-store-thread-actions recovery', () => {
  beforeEach(() => {
    registryMock.getProvider.mockReset()
    vi.unstubAllGlobals()
  })

  it('projects a terminal snapshot that completed while the stream was disconnected', async () => {
    const showTurnCompleteNotification = vi.fn(async () => ({ ok: true }))
    vi.stubGlobal('window', { workwise: { showTurnCompleteNotification } })
    const provider = {
      getThreadDetail: vi.fn(async () => ({
        blocks: [],
        latestSeq: 42,
        threadStatus: 'idle',
        latestTurnId: 'turn-recovered',
        latestTurnStatus: 'failed',
        latestTurnError: 'network failed'
      })),
      subscribeThreadEvents: vi.fn(async () => undefined)
    }
    registryMock.getProvider.mockReturnValue(provider)
    const { actions, state } = buildHarness()
    state.currentTurnId = 'turn-recovered'
    state.currentTurnUserId = 'user-recovered'
    state.liveUsageByThreadId = {
      thr_existing: applyLiveUsageDelta(undefined, 'turn-recovered', 'partial output')
    }
    state.watchTurnCompletion = {}
    state.unreadThreadIds = {}
    state.turnStartedAtByUserId = {}
    state.turnDurationByUserId = {}
    state.turnReasoningFirstAtByUserId = {}
    state.turnReasoningLastAtByUserId = {}
    state.refreshThreads = vi.fn(async () => undefined)
    state.drainQueuedMessages = vi.fn(async () => undefined)

    await expect(actions.recoverActiveTurn()).resolves.toBe(false)

    expect(showTurnCompleteNotification).toHaveBeenCalledWith(expect.objectContaining({
      threadId: 'thr_existing',
      turnId: 'turn-recovered',
      reason: 'error'
    }))
    expect(state.liveUsageByThreadId.thr_existing).toBeUndefined()
  })
})

describe('task coordinator before ordinary chat turns', () => {
  beforeEach(() => {
    vi.spyOn(rendererRuntimeClient, 'getSettings').mockResolvedValue({ codePromptPrefix: '' } as WorkWiseSettingsV2)
  })
  it.each(['task_started', 'input_queued', 'capability_required'] as const)('marks only a user-started task as the foreground preview (%s)', async kind => {
    const { actions, state } = buildHarness()
    state.composerProviderId = 'default'
    const task = { id: 'scheduled-task', status: 'running', scheduledBy: { scheduleId: 'daily' } }
    const result = kind === 'task_started' ? { kind, task, turn: { threadId: 'worker-thread', turnId: 'user-resume-turn' } }
      : kind === 'input_queued' ? { kind, task, input: { id: 'queued-input' } }
      : { kind, task, message: '需要处理', capability: { provider: 'ego-browser', status: 'needs_authorization', message: '需要处理' } }
    const dispatchEvent = vi.fn()
    const coordinateTaskCommand = vi.fn(async () => result)
    vi.stubGlobal('window', { workwise: { coordinateTaskCommand }, dispatchEvent })
    try {
      expect(await actions.sendMessage('继续这个任务')).toBe(true)
      const foreground = dispatchEvent.mock.calls.map(([event]) => event as CustomEvent).filter(event => event.type === 'railwise:foreground-task-artifact-preview')
      expect(foreground.map(event => event.detail)).toEqual(kind === 'task_started'
        ? [{ threadId: 'thr_existing', taskId: task.id }] : [])
      expect(coordinateTaskCommand).toHaveBeenCalledOnce()
    } finally { vi.unstubAllGlobals() }
  })
  it.each([
    {autoCreated:false,concurrentTurn:false},
    {autoCreated:true,concurrentTurn:false},
    {autoCreated:true,concurrentTurn:true}
  ])('settles only the local connector request and preserves real execution (auto-created=$autoCreated, concurrent=$concurrentTurn)', async ({autoCreated,concurrentTurn}) => {
    const harness = buildHarness()
    const {actions,state} = harness
    Object.assign(state,{busy:false,currentTurnId:null,currentTurnUserId:null,lastSeq:0,liveAssistant:'',liveReasoning:'',liveUsageByThreadId:{},
      turnStartedAtByUserId:{},turnDurationByUserId:{},turnReasoningFirstAtByUserId:{},turnReasoningLastAtByUserId:{},codeWorkspaceRoots:[],
      refreshThreads:vi.fn(async () => undefined),composerProviderId:'default',...(autoCreated?{activeThreadId:null,threads:[]}:{})})
    vi.spyOn(rendererRuntimeClient,'getSettings').mockResolvedValue({codePromptPrefix:'',workspaceRoot:'/workspace/workwise'} as WorkWiseSettingsV2)
    const turnId = `command_${'c'.repeat(32)}`
    const targetThreadId = autoCreated?'thr_created':'thr_existing'
    const receipt = {userMessageItemId:`item_${turnId}_user`,resultMessageItemId:`item_${turnId}_receipt`}
    const capability = {provider:'lark',status:'not_installed',message:'飞书连接器尚未安装'}
    const sink = buildThreadEventSink(harness.set,harness.get,{threadId:targetThreadId})
    const replay = async ():Promise<void> => {
      for (const [kind,suffix,role,text] of [['user_message','user','user','帮我处理飞书审批'],['assistant_text','receipt','assistant',capability.message]]) {
        await dispatchRuntimeEvent({kind:'item_created',seq:2,timestamp:'2026-11-10T00:00:00Z',threadId:targetThreadId,turnId,
          itemId:`item_${turnId}_${suffix}`,item:{kind,id:`item_${turnId}_${suffix}`,turnId,threadId:targetThreadId,conversationReceiptId:turnId,role,status:'completed',createdAt:'2026-11-10T00:00:00Z',text}
        } as CoreRuntimeEventJson,sink,async () => undefined)
      }
    }
    const coordinateTaskCommand = vi.fn(async () => {
      if (concurrentTurn) {
        await dispatchRuntimeEvent({kind:'item_created',seq:1,timestamp:'2026-11-10T00:00:00Z',threadId:targetThreadId,turnId:'turn_real',itemId:'item_real_user',
          item:{kind:'user_message',id:'item_real_user',turnId:'turn_real',threadId:targetThreadId,role:'user',status:'completed',createdAt:'2026-11-10T00:00:00Z',text:'另一个真实执行'}
        } as CoreRuntimeEventJson,sink,async () => undefined)
      }
      // SSE may arrive before the command HTTP response, then replay later.
      await replay()
      return {kind:'capability_required',task:{id:'waiting-task',status:'waiting_user'},capability,message:capability.message,receipt}
    })
    const createThread = vi.fn(async () => ({...thread(targetThreadId),status:'idle'}))
    const sendUserMessage = vi.fn()
    registryMock.getProvider.mockReturnValue({createThread,sendUserMessage})
    vi.stubGlobal('window',{workwise:{coordinateTaskCommand}})
    try {
      expect(await actions.sendMessage('帮我处理飞书审批')).toBe(true)
      await replay()
      expect(createThread).toHaveBeenCalledTimes(autoCreated?1:0)
      expect(coordinateTaskCommand).toHaveBeenCalledTimes(1)
      expect(sendUserMessage).not.toHaveBeenCalled()
      expect(state.busy).toBe(concurrentTurn)
      expect(state.currentTurnId).toBe(concurrentTurn?'turn_real':null)
      expect(state.currentTurnUserId).toBe(concurrentTurn?'item_real_user':null)
      expect(Object.keys(state.turnStartedAtByUserId)).toEqual(concurrentTurn?['item_real_user']:[])
      expect(state.blocks.filter(block => block.kind==='user')).toHaveLength(concurrentTurn?2:1)
      expect(state.blocks.filter(block => block.kind==='assistant')).toHaveLength(1)
      expect(state.queuedMessages).toEqual([])
      expect(state.recoverActiveTurn).not.toHaveBeenCalled()
    } finally {clearBusyWatchdog();vi.unstubAllGlobals()}
  })
  it('answers status locally while busy without queueing, stopping or starting a model turn', async () => {
    const { actions, state } = buildHarness()
    const coordinateTaskCommand = vi.fn(async () => ({ kind: 'snapshot', task: { goal: '合成月报', status: 'running' } }))
    vi.stubGlobal('window', { workwise: { coordinateTaskCommand } })
    state.composerProviderId = 'default'
    try {
      expect(await actions.sendMessage('现在做到哪了')).toBe(true)
      expect(coordinateTaskCommand).toHaveBeenCalledWith(expect.objectContaining({ threadId: 'thr_existing', intent: 'auto' }))
      expect(state.queuedMessages).toEqual([])
      expect(state.busy).toBe(true)
      expect(state.blocks.at(-1)).toMatchObject({ kind: 'assistant' })
      expect(state.recoverActiveTurn).not.toHaveBeenCalled()
    } finally { vi.unstubAllGlobals() }
  })

  it('never leaks raw request_host_shell SHA256 packets into assistant blocks when snapshot returns waiting_approval', async () => {
    const { actions, state } = buildHarness()
    state.busy = false
    const rawWaitingReason = `Run request_host_shell\nAuthority: Full host access for this exact command only\nWorkspace SHA256: ${'6'.repeat(64)}\nCommand SHA256: ${'4'.repeat(64)}`
    const coordinateTaskCommand = vi.fn(async () => ({
      kind: 'snapshot',
      task: { id: 'task_promo', goal: '帮我做个宁波睿威的宣传片', status: 'waiting_approval', waitingReason: rawWaitingReason }
    }))
    vi.stubGlobal('window', { workwise: { coordinateTaskCommand } })
    state.composerProviderId = 'default'
    try {
      expect(await actions.sendMessage('继续推进')).toBe(true)
      const assistantBlock = state.blocks.at(-1)
      expect(assistantBlock?.kind).toBe('assistant')
      const replyText = assistantBlock && 'text' in assistantBlock ? assistantBlock.text : ''
      expect(replyText).not.toContain('request_host_shell')
      expect(replyText).not.toContain('SHA256')
      expect(replyText).toBe(i18n.t('common:taskSnapshotWaitingApprovalHint'))
    } finally { vi.unstubAllGlobals() }
  })
  it('persists a supplement or independent task without cancelling existing work', async () => {
    const { actions, state } = buildHarness()
    const coordinateTaskCommand = vi.fn(async () => ({ kind: 'input_queued', task: {}, input: { id: 'input1' } }))
    vi.stubGlobal('window', { workwise: { coordinateTaskCommand } })
    state.composerProviderId = 'default'
    try {
      expect(await actions.sendMessage('再加一章风险分析')).toBe(true)
      expect(state.queuedMessages).toEqual([])
      expect(state.busy).toBe(true)
      expect(coordinateTaskCommand).toHaveBeenCalledTimes(1)
    } finally { vi.unstubAllGlobals() }
  })

  it('drains an older queued image supplement through the durable coordinator without waking a paused task', async () => {
    const { actions, state } = buildHarness()
    state.busy = false
    const queued = { id: 'queued-image', text: '再补充这张图片', displayText: '已附加图片', model: DEEPSEEK_VISION_MODEL_ID, attachmentIds: ['image-1'], attachments: [{ id: 'image-1', kind: 'image', mimeType: 'image/png' }], providerId: 'default' }
    state.queuedMessages = [queued]
    const coordinateTaskCommand = vi.fn(async () => ({ kind: 'input_queued', task: { status: 'paused' }, input: { id: 'saved-image' } }))
    const sendUserMessage = vi.fn()
    registryMock.getProvider.mockReturnValue({ sendUserMessage })
    vi.stubGlobal('window', { workwise: { coordinateTaskCommand } })
    try {
      await actions.drainQueuedMessages()
      expect(coordinateTaskCommand).toHaveBeenCalledOnce()
      expect(coordinateTaskCommand).toHaveBeenCalledWith(expect.objectContaining({ idempotencyKey: 'queued:thr_existing:queued-image', intent: 'auto', request: expect.objectContaining({ displayText: '已附加图片', attachmentIds: ['image-1'] }) }))
      expect(sendUserMessage).not.toHaveBeenCalled()
      expect(state.busy).toBe(false)
      expect(state.queuedMessages).toEqual([])
      expect(state.blocks.find(block => block.kind === 'user')).toMatchObject({ meta: { attachmentIds: ['image-1'] } })
    } finally { vi.unstubAllGlobals() }
  })

  it('routes Write requests through preflight and preserves an actionable capability card without creating a Turn', async () => {
    const { actions, state } = buildHarness()
    state.route = 'write'
    state.ensureWriteThreadForWorkspace = vi.fn(async () => 'thr_existing')
    state.composerProviderId = 'default'
    const capability = {provider:'lark',status:'needs_authorization',message:'需要飞书登录授权'}
    const coordinateTaskCommand = vi.fn(async () => ({kind:'capability_required',task:{id:'waiting-task'},attentionId:'waiting-attention',message:capability.message,capability}))
    const sendUserMessage = vi.fn()
    registryMock.getProvider.mockReturnValue({sendUserMessage})
    vi.stubGlobal('window',{workwise:{coordinateTaskCommand}})
    try {
      expect(await actions.sendMessage('帮我处理飞书待办')).toBe(true)
      expect(coordinateTaskCommand).toHaveBeenCalledWith(expect.objectContaining({threadId:'thr_existing',intent:'auto',request:expect.objectContaining({displayText:'帮我处理飞书待办'})}))
      expect(state.blocks.at(-1)).toMatchObject({kind:'assistant',capabilityCard:{threadId:'thr_existing',taskId:'waiting-task',attentionId:'waiting-attention',capability}})
      expect(state.queuedMessages).toEqual([])
      expect(sendUserMessage).not.toHaveBeenCalled()
      expect(state.recoverActiveTurn).not.toHaveBeenCalled()
    } finally {vi.unstubAllGlobals()}
  })

  it('handles a Write platform decision as a durable local result rather than a fake Turn', async () => {
    const { actions, state } = buildHarness()
    state.route = 'write'
    state.ensureWriteThreadForWorkspace = vi.fn(async () => 'thr_existing')
    state.composerProviderId = 'default'
    const coordinateTaskCommand = vi.fn(async () => ({kind:'attention_required',attentionId:'provider-choice',message:'请先选择本次执行的平台'}))
    const sendUserMessage = vi.fn()
    registryMock.getProvider.mockReturnValue({sendUserMessage})
    vi.stubGlobal('window',{workwise:{coordinateTaskCommand}})
    try {
      expect(await actions.sendMessage('处理钉钉和飞书待办')).toBe(true)
      expect(state.blocks.at(-1)).toMatchObject({kind:'assistant',text:'请先选择本次执行的平台'})
      expect(sendUserMessage).not.toHaveBeenCalled()
      expect(state.queuedMessages).toEqual([])
    } finally {vi.unstubAllGlobals()}
  })

  it('sends explicit model="auto" when composerModel is default empty and provider pickList advertises auto', async () => {
    const sendUserMessage = vi.fn(async () => ({
      turnId: 'turn_auto_cua',
      userMessageItemId: 'item_auto_cua'
    }))
    registryMock.getProvider.mockReturnValue({
      sendUserMessage,
      subscribeThreadEvents: vi.fn(async () => undefined)
    })
    const { actions, state } = buildHarness()
    state.busy = false
    state.composerModel = ''
    state.composerProviderId = 'deepseek'
    state.composerPickList = ['auto', 'deepseek-flash', 'deepseek-v4-pro']
    state.lastSeq = 0
    state.currentTurnId = null
    state.currentTurnUserId = null
    state.turnStartedAtByUserId = {}
    state.turnDurationByUserId = {}
    state.turnReasoningFirstAtByUserId = {}
    state.turnReasoningLastAtByUserId = {}
    state.refreshThreads = vi.fn(async () => undefined)

    await expect(actions.sendMessage('使用 cua 帮我画一匹骏马', 'agent')).resolves.toBe(true)
    expect(sendUserMessage).toHaveBeenCalledWith(
      'thr_existing',
      expect.any(String),
      expect.objectContaining({
        model: 'auto',
        providerId: 'deepseek'
      })
    )
  })
})
