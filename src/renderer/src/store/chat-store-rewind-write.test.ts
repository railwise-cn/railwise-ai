import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMaintenanceActions } from './chat-store-maintenance-actions'
import type { ChatState } from './chat-store-types'
import { useWriteWorkspaceStore } from '../write/write-workspace-store'

describe('rewindAndResend in Write assistant', () => {
  beforeEach(() => {
    useWriteWorkspaceStore.getState().resetWorkspace()
  })

  it('re-injects the active Write document context so retrying never loses the open file', async () => {
    const workspaceRoot = '/tmp/write-ws'
    const activeFilePath = '/tmp/write-ws/1比500地形测绘报价测算表.md'
    const flushSave = vi.fn(async () => true)
    useWriteWorkspaceStore.setState({
      workspaceRoot,
      activeFilePath,
      activeFileKind: 'text',
      fileContent: '# 1:500 地形测绘报价测算表（约 2 万 m²）\n',
      saveRevision: 7,
      assistantModel: '',
      assistantProviderId: '',
      flushSave
    })

    const sendMessage = vi.fn(async () => true)
    const state = {
      busy: false,
      route: 'write',
      activeThreadId: 'thr_write_1',
      workspaceRoot,
      threads: [{ id: 'thr_write_1', workspace: workspaceRoot }],
      blocks: [
        {
          id: 'user_1',
          kind: 'user',
          text: '帮我给这个文档配一张图',
          meta: {
            skillSelections: [{ id: 'document-illustrator', name: 'document-illustrator' }]
          }
        },
        {
          id: 'asst_1',
          kind: 'assistant',
          text: '旧的回答'
        }
      ],
      turnStartedAtByUserId: {},
      turnDurationByUserId: {},
      turnReasoningFirstAtByUserId: {},
      turnReasoningLastAtByUserId: {},
      queuedMessages: [],
      sendMessage
    } as unknown as ChatState

    const set = vi.fn((partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
      const next = typeof partial === 'function' ? partial(state) : partial
      Object.assign(state, next)
    })
    const actions = createMaintenanceActions({
      set: set as never,
      get: () => state,
      sseAbortRef: { current: null }
    })

    await actions.rewindAndResend('user_1', '帮我给这个文档配一张图')

    expect(flushSave).toHaveBeenCalledWith(workspaceRoot)
    expect(sendMessage).toHaveBeenCalledTimes(1)
    const [prompt, mode, options] = sendMessage.mock.calls[0] as unknown as [
      string,
      unknown,
      { displayText?: string; skillSelections?: Array<{ id: string }> }
    ]
    expect(mode).toBeUndefined()
    expect(prompt).toContain('[写作上下文]')
    expect(prompt).toContain('当前文件: 1比500地形测绘报价测算表.md')
    expect(prompt).toContain('帮我给这个文档配一张图')
    expect(options.displayText).toBe('帮我给这个文档配一张图')
    expect(options.skillSelections).toEqual([{ id: 'document-illustrator', name: 'document-illustrator' }])
  })
})
