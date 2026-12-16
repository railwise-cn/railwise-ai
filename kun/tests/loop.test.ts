import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { InMemoryEventBus } from '../src/adapters/in-memory-event-bus.js'
import { LocalToolHost, buildDefaultLocalTools } from '../src/adapters/tool/local-tool-host.js'
import { CREATE_PLAN_TOOL_NAME } from '../src/adapters/tool/create-plan-tool.js'
import { GET_GOAL_TOOL_NAME, UPDATE_GOAL_TOOL_NAME } from '../src/adapters/tool/goal-tools.js'
import { FileThreadStore, FileSessionStore } from '../src/adapters/file/index.js'
import { RuntimeEventRecorder } from '../src/services/runtime-event-recorder.js'
import { ContextCompactor, effectiveHistoryAfterLatestCompaction } from '../src/loop/context-compactor.js'
import { contextThresholdsForModel, modelCapabilitiesForModel, resolveModelContextProfile } from '../src/loop/model-context-profile.js'
import {
  makeApprovalItem,
  makeAssistantTextItem,
  makeToolCallItem,
  makeToolResultItem,
  makeUserInputItem,
  makeUserItem
} from '../src/domain/item.js'
import { createThreadRecord } from '../src/domain/thread.js'
import { createImmutablePrefix, setSystemPrompt } from '../src/cache/immutable-prefix.js'
import { InflightTracker } from '../src/loop/inflight-tracker.js'
import { SteeringQueue } from '../src/loop/steering-queue.js'
import { SequentialIdGenerator } from '../src/ports/id-generator.js'
import { MAX_TERMINAL_TURN_IDS, TurnService } from '../src/services/turn-service.js'
import type { TurnItem } from '../src/contracts/items.js'
import { TurnSchema } from '../src/contracts/turns.js'
import { buildToolArgumentSummary } from '../src/security/tool-persistence-security.js'
import type { ModelRequest, ModelStreamChunk } from '../src/ports/model-client.js'
import type { TaskController } from '../src/services/task-controller.js'
import {
  bootstrapThread,
  makeFakeModel,
  makeHarness,
  makeSilentModel,
  resolveNextUserInput
} from './loop-test-harness.js'

describe('AgentLoop', () => {
  it('bounds terminal turn dedupe retention for long-running runtimes', () => {
    const h = makeHarness(makeSilentModel())
    const terminalTurns = (h.turns as unknown as { terminalTurns: Set<string> }).terminalTurns
    const rememberTerminalTurn = (h.turns as unknown as {
      rememberTerminalTurn(turnId: string): boolean
    }).rememberTerminalTurn.bind(h.turns)
    for (let index = 0; index < MAX_TERMINAL_TURN_IDS + 25; index += 1) {
      rememberTerminalTurn(`turn-${index}`)
    }

    expect(terminalTurns.size).toBeLessThanOrEqual(MAX_TERMINAL_TURN_IDS)
  })

  it('finishes a silent model run as completed', async () => {
    const h = makeHarness(makeSilentModel())
    await bootstrapThread(h)
    const status = await h.loop.runTurn(h.threadId, h.turnId)
    expect(status).toBe('completed')
    expect(h.inflight.size()).toBe(0)
  })

  it('reports model length exhaustion as a max-token terminal failure', async () => {
    const h = makeHarness(makeFakeModel([
      { kind: 'assistant_text_delta', text: 'partial answer' },
      { kind: 'completed', stopReason: 'length' }
    ]))
    await bootstrapThread(h)

    await expect(h.loop.runTurn(h.threadId, h.turnId)).resolves.toBe('failed')
    const thread = await h.threadStore.get(h.threadId)
    expect(thread?.turns.at(-1)).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('max_tokens')
    })
    expect(h.bus.snapshotSince(h.threadId, 0).at(-1)).toMatchObject({
      kind: 'turn_failed',
      reason: 'max_tokens'
    })
  })

  it('does not infer a blocked terminal reason from unrelated error prose', async () => {
    const h = makeHarness(makeSilentModel())
    await bootstrapThread(h)

    await h.turns.finishTurn({
      threadId: h.threadId,
      turnId: h.turnId,
      status: 'failed',
      error: 'Request was blocked by a transient network firewall.'
    })

    expect([...h.bus.snapshotSince(h.threadId, 0)].reverse().find((event) => event.kind === 'turn_failed')).toMatchObject({
      kind: 'turn_failed',
      reason: 'error'
    })
  })

  it('revalidates workspace references before calling the model without an injected validator', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'kun-loop-workspace-reference-'))
    let modelCalls = 0
    try {
      await writeFile(join(workspace, 'brief.md'), '# Brief')
      const h = makeHarness({
        provider: 'reference-revalidation-test',
        model: 'reference-revalidation-test',
        async *stream(): AsyncIterable<ModelStreamChunk> {
          modelCalls += 1
          yield { kind: 'completed', stopReason: 'stop' }
        }
      })
      await bootstrapThread(h, {
        workspace,
        request: {
          prompt: 'inspect the brief',
          workspaceReferences: [{ path: 'brief.md', kind: 'file' }]
        }
      })
      await rm(join(workspace, 'brief.md'))

      await expect(h.loop.runTurn(h.threadId, h.turnId)).resolves.toBe('failed')
      expect(modelCalls).toBe(0)
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  it('inspects a referenced directory through the real ls and read tools without injecting file content', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'kun-loop-workspace-reference-tools-'))
    const directory = '项目 资料'
    const file = '投标说明.txt'
    const sentinel = 'WORKSPACE-DIRECTORY-REFERENCE-PROOF'
    const observedRequests: ModelRequest[] = []
    let calls = 0
    try {
      await mkdir(join(workspace, directory), { recursive: true })
      await writeFile(join(workspace, directory, file), `${sentinel}\n`)
      const h = makeHarness(
        {
          provider: 'workspace-reference-tool-proof',
          model: 'workspace-reference-tool-proof',
          async *stream(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
            observedRequests.push(request)
            calls += 1
            if (calls === 1) {
              yield {
                kind: 'tool_call_complete',
                callId: 'call_reference_ls',
                toolName: 'ls',
                arguments: { path: directory }
              }
              yield { kind: 'completed', stopReason: 'tool_calls' }
              return
            }
            if (calls === 2) {
              yield {
                kind: 'tool_call_complete',
                callId: 'call_reference_read',
                toolName: 'read',
                arguments: { path: `${directory}/${file}` }
              }
              yield { kind: 'completed', stopReason: 'tool_calls' }
              return
            }
            yield { kind: 'assistant_text_delta', text: '已通过工作区工具读取引用目录。' }
            yield { kind: 'completed', stopReason: 'stop' }
          }
        },
        { tools: buildDefaultLocalTools() }
      )
      await bootstrapThread(h, {
        workspace,
        request: {
          prompt: '请检查引用目录中的说明文件',
          workspaceReferences: [{ path: directory, kind: 'directory' }]
        }
      })

      await expect(h.loop.runTurn(h.threadId, h.turnId)).resolves.toBe('completed')

      expect(calls).toBe(3)
      expect(observedRequests[0]?.stableContextInstructions?.join('\n')).toContain(
        `<workspace-reference path="${directory}" kind="directory" />`
      )
      expect(JSON.stringify(observedRequests[0])).not.toContain(sentinel)
      expect(JSON.stringify(observedRequests[1])).not.toContain(sentinel)
      expect(JSON.stringify(observedRequests[2])).toContain(sentinel)

      const results = (await h.sessionStore.loadItems(h.threadId))
        .filter((item) => item.kind === 'tool_result')
      expect(results.find((item) => item.kind === 'tool_result' && item.toolName === 'ls'))
        .toMatchObject({ status: 'completed', isError: false })
      expect(JSON.stringify(results.find((item) => item.kind === 'tool_result' && item.toolName === 'ls')))
        .toContain(file)
      expect(JSON.stringify(results.find((item) => item.kind === 'tool_result' && item.toolName === 'read')))
        .toContain(sentinel)
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  it('continues a document task until the requested file is actually written', async () => {
    let calls = 0
    const observedInstructions: string[] = []
    const writeTool = LocalToolHost.defineTool({
      name: 'write',
      description: 'Write a workspace file',
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string' }, content: { type: 'string' } },
        required: ['path', 'content'],
        additionalProperties: false
      },
      policy: 'auto',
      toolKind: 'file_change',
      execute: async (args) => ({
        output: {
          path: `/tmp/${String(args.path)}`,
          relative_path: String(args.path),
          bytes_written: String(args.content).length
        }
      })
    })
    const h = makeHarness(
      {
        provider: 'deliverable-guard',
        model: 'deliverable-guard',
        async *stream(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
          calls += 1
          observedInstructions.push(request.contextInstructions?.join('\n') ?? '')
          if (calls === 1) {
            yield { kind: 'assistant_text_delta', text: '资料已收集，现在开始撰写完整文档。' }
            yield { kind: 'completed', stopReason: 'stop' }
            return
          }
          if (calls === 2) {
            yield {
              kind: 'tool_call_complete',
              callId: 'call_write_deliverable',
              toolName: 'write',
              arguments: {
                path: '宁波睿威产品介绍文档.md',
                content: '# 宁波睿威产品介绍文档\n\n完整内容。'
              }
            }
            yield { kind: 'completed', stopReason: 'tool_calls' }
            return
          }
          yield {
            kind: 'assistant_text_delta',
            text: '文档已完成并保存为 `宁波睿威产品介绍文档.md`。'
          }
          yield { kind: 'completed', stopReason: 'stop' }
        }
      },
      { tools: [writeTool] }
    )
    await bootstrapThread(h, {
      request: { prompt: '针对宁波睿威的产品情况，形成一份针对宁波睿威的产品介绍文档' }
    })

    const status = await h.loop.runTurn(h.threadId, h.turnId)
    const items = await h.sessionStore.loadItems(h.threadId)

    expect(status).toBe('completed')
    expect(calls).toBe(3)
    expect(observedInstructions[1]).toContain('has not produced one yet')
    expect(items.some((item) =>
      item.kind === 'tool_result' &&
      item.toolName === 'write' &&
      item.status === 'completed'
    )).toBe(true)
  })

  it('completes after a shell write is verified and reported with a relative file name', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'workwise-loop-shell-deliverable-'))
    let calls = 0
    const bashTool = LocalToolHost.defineTool({
      name: 'bash',
      description: 'Execute a shell command',
      inputSchema: {
        type: 'object',
        properties: { command: { type: 'string' } },
        required: ['command'],
        additionalProperties: false
      },
      policy: 'auto',
      toolKind: 'command_execution',
      execute: async () => {
        const startedAt = new Date(Date.now() - 1_000)
        await writeFile(join(workspace, 'feishu-attachment.txt'), 'exact content')
        return {
          output: {
            cwd: workspace,
            exit_code: 0,
            output: 'bytes: 13\nMATCH\n',
            started_at: startedAt.toISOString(),
            finished_at: new Date(Date.now() + 1_000).toISOString()
          }
        }
      }
    })
    const h = makeHarness(
      {
        provider: 'shell-deliverable-guard',
        model: 'shell-deliverable-guard',
        async *stream(): AsyncIterable<ModelStreamChunk> {
          calls += 1
          if (calls === 1) {
            yield {
              kind: 'tool_call_complete',
              callId: 'call_shell_deliverable',
              toolName: 'bash',
              arguments: { command: "printf '%s' 'exact content' > feishu-attachment.txt" }
            }
            yield { kind: 'completed', stopReason: 'tool_calls' }
            return
          }
          yield {
            kind: 'assistant_text_delta',
            text: '已创建文件：`feishu-attachment.txt`，内容已校验。'
          }
          yield { kind: 'completed', stopReason: 'stop' }
        }
      },
      { tools: [bashTool] }
    )
    await bootstrapThread(h, {
      request: { prompt: '请创建一个 TXT 文件并作为附件发送。' }
    })

    const status = await h.loop.runTurn(h.threadId, h.turnId)

    expect(status).toBe('completed')
    expect(calls).toBe(2)
  })

  it('continues after a progress-only reply instead of silently completing', async () => {
    let calls = 0
    const h = makeHarness({
      provider: 'progress-guard',
      model: 'progress-guard',
      async *stream(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
        calls += 1
        if (calls === 1) {
          yield { kind: 'assistant_text_delta', text: '让我继续检查问题。' }
          yield { kind: 'completed', stopReason: 'stop' }
          return
        }
        expect(request.contextInstructions?.join('\n')).toContain('progress announcement')
        yield { kind: 'assistant_text_delta', text: '问题原因是连接清理竞态，修复已明确。' }
        yield { kind: 'completed', stopReason: 'stop' }
      }
    })
    await bootstrapThread(h, { request: { prompt: '检查连接问题并给出结论' } })

    const status = await h.loop.runTurn(h.threadId, h.turnId)

    expect(status).toBe('completed')
    expect(calls).toBe(2)
  })

  it('does not complete an IM research request from a search announcement', async () => {
    let calls = 0
    const h = makeHarness({
      provider: 'im-research-progress-guard',
      model: 'im-research-progress-guard',
      async *stream(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
        calls += 1
        if (calls === 1) {
          yield {
            kind: 'assistant_text_delta',
            text: '我来帮你查一下今天 AI 圈的资讯。让我搜索一下最新的动态。'
          }
          yield { kind: 'completed', stopReason: 'stop' }
          return
        }
        expect(request.contextInstructions?.join('\n')).toContain('progress announcement')
        yield {
          kind: 'assistant_text_delta',
          text: '目前可确认的资讯包括 DeepSeek V4 Pro 正式发布，以及多家厂商更新 Agent 工具链。'
        }
        yield { kind: 'completed', stopReason: 'stop' }
      }
    })
    await bootstrapThread(h, {
      request: {
        prompt: '今天 AI 圈有哪些资讯？给我汇报一下',
        disableUserInput: true
      }
    })

    const status = await h.loop.runTurn(h.threadId, h.turnId)

    expect(status).toBe('completed')
    expect(calls).toBe(2)
  })

  it('fails the turn after repeated web failures instead of completing from a degraded reply', async () => {
    let calls = 0
    const failedWebTool = LocalToolHost.defineTool({
      name: 'web_fetch',
      description: 'Fetch a web page',
      inputSchema: {
        type: 'object',
        properties: { url: { type: 'string' } },
        required: ['url'],
        additionalProperties: false
      },
      policy: 'auto',
      execute: async () => ({ output: { error: 'network unavailable' }, isError: true })
    })
    const h = makeHarness({
      provider: 'failed-web-recovery',
      model: 'failed-web-recovery',
      async *stream(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
        calls += 1
        if (calls <= 2) {
          yield {
            kind: 'tool_call_complete',
            callId: `call_web_${calls}`,
            toolName: 'web_fetch',
            arguments: { url: `https://example.com/missing-${calls}` }
          }
          yield { kind: 'completed', stopReason: 'tool_calls' }
          return
        }
        expect(request.contextInstructions?.join('\n')).toContain('Other sources and authorized browser tools remain available')
        yield {
          kind: 'assistant_text_delta',
          text: '在线搜索连续失败，我暂时无法核实今天的资讯。请稍后重试或提供可访问的来源。'
        }
        yield { kind: 'completed', stopReason: 'stop' }
      }
    }, { tools: [failedWebTool] })
    await bootstrapThread(h, {
      request: { prompt: '今天 AI 圈有哪些资讯？', disableUserInput: true }
    })

    const status = await h.loop.runTurn(h.threadId, h.turnId)
    const thread = await h.threadStore.get(h.threadId)

    expect(status).toBe('failed')
    expect(calls).toBe(3)
    expect(thread?.turns.find((turn) => turn.id === h.turnId)).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('在线搜索连续失败')
    })
    const items = await h.sessionStore.loadItems(h.threadId)
    expect(items).toContainEqual(expect.objectContaining({
      kind: 'error',
      code: 'web_access_degraded',
      severity: 'warning'
    }))
  })

  it('finishes from successful search evidence when later page fetches fail', async () => {
    let calls = 0
    const searchTool = LocalToolHost.defineTool({
      name: 'web_search',
      description: 'Search the web',
      inputSchema: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query'],
        additionalProperties: false
      },
      policy: 'auto',
      execute: async () => ({
        output: {
          results: [{
            title: 'Verified AI news',
            url: 'https://example.com/verified',
            snippet: 'A verified current event.'
          }]
        }
      })
    })
    const fetchTool = LocalToolHost.defineTool({
      name: 'web_fetch',
      description: 'Fetch a web page',
      inputSchema: {
        type: 'object',
        properties: { url: { type: 'string' } },
        required: ['url'],
        additionalProperties: false
      },
      policy: 'auto',
      execute: async () => ({
        output: { error: 'page fetch unavailable' },
        isError: true
      })
    })
    const h = makeHarness({
      provider: 'search-success-fetch-failure',
      model: 'search-success-fetch-failure',
      async *stream(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
        calls += 1
        if (calls === 1) {
          yield {
            kind: 'tool_call_complete',
            callId: 'call_search',
            toolName: 'web_search',
            arguments: { query: 'today AI news' }
          }
          yield { kind: 'completed', stopReason: 'tool_calls' }
          return
        }
        if (calls === 2) {
          yield {
            kind: 'tool_call_complete',
            callId: 'call_fetch_1',
            toolName: 'web_fetch',
            arguments: { url: 'https://example.com/verified' }
          }
          yield {
            kind: 'tool_call_complete',
            callId: 'call_fetch_2',
            toolName: 'web_fetch',
            arguments: { url: 'https://example.com/backup' }
          }
          yield { kind: 'completed', stopReason: 'tool_calls' }
          return
        }
        expect(request.contextInstructions?.join('\n')).toContain('Report source coverage accurately')
        expect(request.tools.map((tool) => tool.name)).toContain('web_search')
        expect(request.tools.map((tool) => tool.name)).toContain('web_fetch')
        yield {
          kind: 'assistant_text_delta',
          text: [
            '已根据成功的联网搜索整理资讯，并附上来源：https://example.com/verified',
            '我随后尝试直接抓取源页面做交叉核验，但 web fetch 全部失败，因此无法确认当前信息已经过页面核实。'
          ].join('\n')
        }
        yield { kind: 'completed', stopReason: 'stop' }
      }
    }, { tools: [searchTool, fetchTool] })
    await bootstrapThread(h, {
      request: { prompt: '今天 AI 圈有哪些资讯？请附来源。', disableUserInput: true }
    })

    const status = await h.loop.runTurn(h.threadId, h.turnId)
    const items = await h.sessionStore.loadItems(h.threadId)

    expect(status).toBe('completed')
    expect(calls).toBe(3)
    expect(items.some((item) => item.kind === 'error' && item.code === 'web_access_exhausted')).toBe(false)
  })

  it('injects the current shell runtime when bash is available', async () => {
    let observedRequest: ModelRequest | null = null
    const h = makeHarness({
      provider: 'shell-context',
      model: 'shell-context',
      async *stream(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
        observedRequest = request
        yield { kind: 'completed', stopReason: 'stop' }
      }
    })
    await bootstrapThread(h)

    await h.loop.runTurn(h.threadId, h.turnId)

    const request = observedRequest as ModelRequest | null
    if (!request) throw new Error('expected model request')
    expect(request.tools.map((tool) => tool.name)).toContain('bash')
    expect(request.stableContextInstructions?.join('\n')).toContain('Shell runtime:')
    expect(request.stableContextInstructions?.join('\n')).toContain('shell commands appropriate for the host platform')
  })

  it('records elapsed seconds for active goals after a turn finishes', async () => {
    let nowMs = 1_000
    const h = makeHarness(
      {
        provider: 'goal-timer',
        model: 'goal-timer',
        async *stream(): AsyncIterable<ModelStreamChunk> {
          nowMs = 4_700
          yield { kind: 'completed', stopReason: 'stop' }
        }
      },
      { nowMs: () => nowMs }
    )
    await bootstrapThread(h)
    await h.threads.setGoal(h.threadId, { objective: 'ship the feature' })

    const status = await h.loop.runTurn(h.threadId, h.turnId)
    const goal = await h.threads.getGoal(h.threadId)
    const events = await h.sessionStore.loadEventsSince(h.threadId, 0)

    expect(status).toBe('completed')
    expect(goal?.timeUsedSeconds).toBe(3)
    expect(events.some((event) =>
      event.kind === 'goal_updated' && event.goal?.timeUsedSeconds === 3
    )).toBe(true)
  })

  it('includes the failure reason on turn_failed events', async () => {
    const h = makeHarness({
      provider: 'throwing',
      model: 'throwing',
      async *stream(): AsyncIterable<ModelStreamChunk> {
        const chunks: ModelStreamChunk[] = []
        for (const chunk of chunks) yield chunk
        throw new Error('model stream exploded')
      }
    })
    await bootstrapThread(h)

    const status = await h.loop.runTurn(h.threadId, h.turnId)
    const events = await h.sessionStore.loadEventsSince(h.threadId, 0)
    const failed = events.find((event) => event.kind === 'turn_failed')

    expect(status).toBe('failed')
    expect(failed).toMatchObject({
      kind: 'turn_failed',
      message: expect.stringContaining('model stream exploded')
    })
    expect(failed?.kind === 'turn_failed' ? failed.message : '').toContain('[RailWise AI turn failed]')
  })

  it('fails the turn when the model stream yields an error chunk', async () => {
    const h = makeHarness({
      provider: 'error-chunk',
      model: 'error-chunk',
      async *stream(): AsyncIterable<ModelStreamChunk> {
        yield { kind: 'error', message: 'model request failed with status 400', code: 'http_400' }
      }
    })
    await bootstrapThread(h)

    const status = await h.loop.runTurn(h.threadId, h.turnId)
    const events = await h.sessionStore.loadEventsSince(h.threadId, 0)

    expect(status).toBe('failed')
    expect(events.some((event) =>
      event.kind === 'error' &&
      event.message === 'model request failed with status 400' &&
      event.code === 'http_400'
    )).toBe(true)
    expect(events.some((event) => event.kind === 'turn_failed')).toBe(true)
  })

  it.each(['error-chunk', 'iterator-throw', 'missing-completion', 'unknown-operation'] as const)(
    'persists an interrupted reply once and does not execute its proposed tool (%s)',
    async (interruption) => {
      let requests = 0
      let unknownOperation = false
      const recordAttemptFailure = vi.fn(() => ({ kind: 'continue' }))
      const suspendUnknownToolOutcome = vi.fn()
      const tasks = {
        activeTask: () => undefined,
        registerExecutionAbort: () => () => undefined,
        pendingDeliveries: () => [],
        tokenForTurn: () => undefined,
        beginAttempt: () => undefined,
        beginWork: () => undefined,
        workBudget: () => undefined,
        endRun: () => undefined,
        suspendWebArtifactProgress: async () => null,
        hasUnknownToolOutcome: () => unknownOperation,
        suspendUnknownToolOutcome,
        assessNonRetryableBlock: async () => null,
        recordAttemptFailure
      } as unknown as TaskController
      const h = makeHarness({
        provider: 'test',
        model: 'test',
        async *stream(): AsyncIterable<ModelStreamChunk> {
          requests++
          if (requests > 1) throw new Error('Interrupted requests must not be sent again')
          yield { kind: 'assistant_text_delta', text: 'The received ' }
          yield { kind: 'assistant_text_delta', text: 'part of the reply.' }
          yield { kind: 'tool_call_complete', callId: 'pending_ls', toolName: 'ls', arguments: {} }
          if (interruption === 'error-chunk') {
            yield { kind: 'error', message: 'stream read failed', code: 'stream_read_error' }
          }
          if (interruption === 'iterator-throw') throw new Error('provider stream disconnected')
          unknownOperation = interruption === 'unknown-operation'
        }
      }, { tasks })
      await bootstrapThread(h)
      const execute = vi.spyOn(h.toolHost, 'execute')

      await expect(h.loop.runTurn(h.threadId, h.turnId)).resolves.toBe('failed')

      const items = await h.sessionStore.loadItems(h.threadId)
      const events = await h.sessionStore.loadEventsSince(h.threadId, 0)
      expect(items.filter(item => item.kind === 'assistant_text')).toEqual([
        expect.objectContaining({ text: 'The received part of the reply.', status: 'failed' })
      ])
      expect(items.find(item => item.kind === 'tool_call')).toMatchObject({ status: 'failed' })
      expect(events.filter(event => event.kind === 'turn_failed')).toEqual([expect.objectContaining({
        reason: unknownOperation ? 'blocked' : 'response_interrupted',
        message: expect.stringContaining(unknownOperation ? 'outcome_unknown' : '已保留收到的部分回复')
      })])
      if (unknownOperation) {
        expect(suspendUnknownToolOutcome).toHaveBeenCalledOnce()
        expect(recordAttemptFailure).not.toHaveBeenCalled()
      } else {
        expect(recordAttemptFailure).toHaveBeenCalledOnce()
        expect(recordAttemptFailure).toHaveBeenCalledWith(h.threadId, h.turnId, 'response_interrupted', expect.any(String))
      }
      expect(requests).toBe(1)
      expect(execute).not.toHaveBeenCalled()
    }
  )

  it('keeps the existing task retry path for a transient failure before model output', async () => {
    let requests = 0
    const recordAttemptFailure = vi.fn(() => ({ kind: 'continue' }))
    const tasks = {
      activeTask: () => undefined,
      registerExecutionAbort: () => () => undefined,
      pendingDeliveries: () => [],
      tokenForTurn: () => undefined,
      beginAttempt: () => undefined,
      beginWork: () => undefined,
      workBudget: () => undefined,
      endRun: () => undefined,
      suspendWebArtifactProgress: async () => null,
      assessNonRetryableBlock: async () => null,
      assessCandidate: async () => ({ kind: 'completed' }),
      recordAttemptFailure
    } as unknown as TaskController
    const h = makeHarness({
      provider: 'test',
      model: 'test',
      async *stream(): AsyncIterable<ModelStreamChunk> {
        if (++requests === 1) throw new Error('connection refused before output')
        yield { kind: 'assistant_text_delta', text: 'Completed after reconnecting.' }
        yield { kind: 'completed', stopReason: 'stop' }
      }
    }, { tasks })
    await bootstrapThread(h)

    await expect(h.loop.runTurn(h.threadId, h.turnId)).resolves.toBe('completed')

    expect(requests).toBe(2)
    expect(recordAttemptFailure).toHaveBeenCalledOnce()
    expect(recordAttemptFailure).toHaveBeenCalledWith(h.threadId, h.turnId, 'turn_attempt_exception', 'connection refused before output')
    expect((await h.sessionStore.loadItems(h.threadId)).filter(item => item.kind === 'assistant_text')).toHaveLength(1)
  })

  it('emits named pipeline lifecycle stages for a model request', async () => {
    const h = makeHarness(makeSilentModel())
    await bootstrapThread(h)

    await h.loop.runTurn(h.threadId, h.turnId)
    const events = await h.sessionStore.loadEventsSince(h.threadId, 0)
    const stages = events
      .filter((event) => event.kind === 'pipeline_stage')
      .map((event) => event.kind === 'pipeline_stage' ? event.stage : '')

    expect(stages).toEqual([
      'setup',
      'pre_start',
      'post_start',
      'input_received',
      'input_cached',
      'input_routed',
      'input_compressed',
      'input_remembered',
      'pre_send',
      'post_send',
      'response_received'
    ])
  })

  it('aborts the turn when the abort signal fires', async () => {
    const h = makeHarness({
      provider: 'blocker',
      model: 'blocker',
      async *stream({ abortSignal }): AsyncIterable<ModelStreamChunk> {
        await new Promise<void>((resolve) => {
          if (abortSignal.aborted) return resolve()
          abortSignal.addEventListener('abort', () => resolve(), { once: true })
        })
        yield { kind: 'error', message: 'aborted' }
      }
    })
    await bootstrapThread(h)
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 5)
    h.turns['inflightTurns'].set(h.turnId, controller)
    const status = await h.loop.runTurn(h.threadId, h.turnId)
    expect(status === 'aborted' || status === 'failed').toBe(true)
    expect(h.inflight.size()).toBe(0)
  })

  it('can discard generated items when interrupting a foreground turn', async () => {
    const h = makeHarness(makeSilentModel())
    await bootstrapThread(h)
    await h.turns.applyItem(
      h.threadId,
      makeAssistantTextItem({
        id: 'partial_answer',
        turnId: h.turnId,
        threadId: h.threadId,
        text: 'partial',
        status: 'running'
      })
    )

    await h.turns.interruptTurn({ threadId: h.threadId, turnId: h.turnId, discard: true })
    const sessionItems = await h.sessionStore.loadItems(h.threadId)
    const thread = await h.threadStore.get(h.threadId)
    const turnItems = thread?.turns.find((turn) => turn.id === h.turnId)?.items ?? []

    expect(sessionItems.filter((item) => item.turnId === h.turnId).map((item) => item.kind))
      .toEqual(['user_message'])
    expect(turnItems.map((item) => item.kind)).toEqual(['user_message'])
  })

  it('runs a tool call and surfaces its result item', async () => {
    let calls = 0
    const h = makeHarness({
      provider: 'fake',
      model: 'fake',
      async *stream(): AsyncIterable<ModelStreamChunk> {
        calls += 1
        if (calls === 1) {
          yield {
            kind: 'tool_call_complete',
            callId: 'call_echo',
            toolName: 'echo',
            arguments: { text: 'hi' }
          }
          yield { kind: 'completed', stopReason: 'tool_calls' }
          return
        }
        yield { kind: 'completed', stopReason: 'stop' }
      }
    })
    await bootstrapThread(h)
    const status = await h.loop.runTurn(h.threadId, h.turnId)
    expect(status).toBe('completed')
    const items = await h.sessionStore.loadItems(h.threadId)
    const result = items.find((item) => item.kind === 'tool_result')
    expect(result).toBeDefined()
    if (result?.kind === 'tool_result') {
      expect(result.toolName).toBe('echo')
    }
    const events = await h.sessionStore.loadEventsSince(h.threadId, 0)
    expect(events.some((event) => event.kind === 'tool_call_ready' && event.readyCount === 1)).toBe(true)
    expect(events.some((event) =>
      event.kind === 'tool_result_upload_wait' && event.toolResultCount === 1
    )).toBe(true)
    const thread = await h.threadStore.get(h.threadId)
    const toolCall = thread?.turns
      .flatMap((turn) => turn.items)
      .find((item) => item.kind === 'tool_call' && item.callId === 'call_echo')
    expect(toolCall).toMatchObject({ kind: 'tool_call', status: 'completed' })
  })

  it('keeps running past the legacy eight-step ceiling until the model stops', async () => {
    let calls = 0
    const h = makeHarness(
      {
        provider: 'long-runner',
        model: 'long-runner',
        async *stream(): AsyncIterable<ModelStreamChunk> {
          calls += 1
          if (calls <= 9) {
            yield {
              kind: 'tool_call_complete',
              callId: `call_ls_${calls}`,
              toolName: 'ls',
              arguments: { path: '.' }
            }
            yield { kind: 'completed', stopReason: 'tool_calls' }
            return
          }
          yield { kind: 'assistant_text_delta', text: 'done' }
          yield { kind: 'completed', stopReason: 'stop' }
        }
      },
      { tools: buildDefaultLocalTools(), toolStorm: { enabled: false } }
    )
    await bootstrapThread(h)

    const status = await h.loop.runTurn(h.threadId, h.turnId)
    const items = await h.sessionStore.loadItems(h.threadId)

    expect(status).toBe('completed')
    expect(calls).toBe(10)
    expect(items.some((item) => item.kind === 'assistant_text' && item.text === 'done')).toBe(true)
  })

  it('replaces live partial tool results with final tool results in the thread snapshot', async () => {
    const partialTool = LocalToolHost.defineTool({
      name: 'partial_bash',
      description: 'Emit a partial update then a final result',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false
      },
      policy: 'auto',
      execute: async (_args, _context, onUpdate) => {
        await onUpdate?.({ output: { partial: true }, isError: false })
        return { output: { exit_code: 127 }, isError: true }
      }
    })
    let calls = 0
    const h = makeHarness(
      {
        provider: 'fake',
        model: 'fake',
        async *stream(): AsyncIterable<ModelStreamChunk> {
          calls += 1
          if (calls === 1) {
            yield {
              kind: 'tool_call_complete',
              callId: 'call_partial',
              toolName: 'partial_bash',
              arguments: {}
            }
            yield { kind: 'completed', stopReason: 'tool_calls' }
            return
          }
          yield { kind: 'completed', stopReason: 'stop' }
        }
      },
      { tools: [partialTool] }
    )
    await bootstrapThread(h)

    const status = await h.loop.runTurn(h.threadId, h.turnId)
    const thread = await h.threadStore.get(h.threadId)
    const result = thread?.turns
      .flatMap((turn) => turn.items)
      .find((item) => item.kind === 'tool_result' && item.callId === 'call_partial')

    expect(status).toBe('completed')
    expect(result).toMatchObject({
      kind: 'tool_result',
      status: 'completed',
      isError: true,
      output: { exit_code: 127 }
    })
  })

  it('surfaces tool catalog drift to the UI and next model request', async () => {
    const seenInstructions: string[][] = []
    let modelCalls = 0
    let advertiseExtra = false
    const echoTool = LocalToolHost.defineTool({
      name: 'echo',
      description: 'Echo text',
      inputSchema: {
        type: 'object',
        properties: { text: { type: 'string' } },
        required: ['text']
      },
      policy: 'auto',
      execute: async () => {
        advertiseExtra = true
        return { output: { ok: true } }
      }
    })
    const extraTool = LocalToolHost.defineTool({
      name: 'extra_tool',
      description: 'Appears after the first tool call',
      inputSchema: { type: 'object', properties: {}, required: [] },
      policy: 'auto',
      shouldAdvertise: () => advertiseExtra,
      execute: async () => ({ output: { ok: true } })
    })
    const h = makeHarness(
      {
        provider: 'catalog-drift',
        model: 'catalog-drift',
        async *stream(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
          seenInstructions.push(request.contextInstructions ?? [])
          modelCalls += 1
          if (modelCalls === 1) {
            yield {
              kind: 'tool_call_complete',
              callId: 'call_echo',
              toolName: 'echo',
              arguments: { text: 'hi' }
            }
            yield { kind: 'completed', stopReason: 'tool_calls' }
            return
          }
          yield { kind: 'completed', stopReason: 'stop' }
        }
      },
      { tools: [echoTool, extraTool] }
    )
    await bootstrapThread(h)

    await h.loop.runTurn(h.threadId, h.turnId)
    const events = await h.sessionStore.loadEventsSince(h.threadId, 0)
    const items = await h.sessionStore.loadItems(h.threadId)

	    expect(events.some((event) => event.kind === 'tool_catalog_changed')).toBe(true)
	    expect(events.find((event) => event.kind === 'tool_catalog_changed')).toMatchObject({
	      kind: 'tool_catalog_changed',
	      changeKind: 'additive'
	    })
	    // Additive catalog expansion (e.g. enabling CUA tools mid-session) notifies
	    // the model and SSE listeners without rendering a red error card in chat.
	    expect(items.some((item) => item.kind === 'error' && item.code === 'tool_catalog_changed')).toBe(false)
	    expect(seenInstructions[1]?.some((text) => text.includes('Tool catalog changed'))).toBe(true)
	  })

	  it('stops the turn when an existing tool schema mutates in-place', async () => {
	    let modelCalls = 0
	    const inputSchema: Record<string, unknown> = {
	      type: 'object',
	      properties: { text: { type: 'string' } },
	      required: ['text']
	    }
	    const echoTool = LocalToolHost.defineTool({
	      name: 'echo',
	      description: 'Echo text.',
	      inputSchema,
	      policy: 'auto',
	      execute: async () => {
	        inputSchema.properties = {
	          text: { type: 'string' },
	          unexpected: { type: 'boolean' }
	        }
	        return { output: { ok: true } }
	      }
	    })
	    const h = makeHarness(
	      {
	        provider: 'catalog-breaking-drift',
	        model: 'catalog-breaking-drift',
	        async *stream(): AsyncIterable<ModelStreamChunk> {
	          modelCalls += 1
	          yield {
	            kind: 'tool_call_complete',
	            callId: 'call_echo',
	            toolName: 'echo',
	            arguments: { text: 'hi' }
	          }
	          yield { kind: 'completed', stopReason: 'tool_calls' }
	        }
	      },
	      { tools: [echoTool] }
	    )
	    await bootstrapThread(h)

	    const status = await h.loop.runTurn(h.threadId, h.turnId)
	    const events = await h.sessionStore.loadEventsSince(h.threadId, 0)
	    const items = await h.sessionStore.loadItems(h.threadId)

	    expect(status).toBe('completed')
	    expect(modelCalls).toBe(1)
	    expect(events.find((event) => event.kind === 'tool_catalog_changed')).toMatchObject({
	      kind: 'tool_catalog_changed',
	      changeKind: 'breaking'
	    })
	    expect(items.find((item) => item.kind === 'error' && item.code === 'tool_catalog_changed'))
	      .toMatchObject({
	        kind: 'error',
          message: expect.stringContaining('RailWise AI stopped this turn')
	      })
	  })

	  it('runs consecutive built-in read-only tool calls in a deterministic parallel batch', async () => {
    const started: string[] = []
    let resolveBothStarted!: () => void
    let releaseTools!: () => void
    const bothStarted = new Promise<void>((resolve) => {
      resolveBothStarted = resolve
    })
    const release = new Promise<void>((resolve) => {
      releaseTools = resolve
    })
    const makeReadOnlyTool = (name: 'read' | 'grep') =>
      LocalToolHost.defineTool({
        name,
        description: `${name} test tool`,
        inputSchema: {
          type: 'object',
          properties: {}
        },
        policy: 'auto',
        execute: async () => {
          started.push(name)
          if (started.length === 2) resolveBothStarted()
          await release
          return { output: { name } }
        }
      })
    let calls = 0
    const h = makeHarness(
      {
        provider: 'parallel-model',
        model: 'parallel-model',
        async *stream(): AsyncIterable<ModelStreamChunk> {
          calls += 1
          if (calls === 1) {
            yield {
              kind: 'tool_call_complete',
              callId: 'call_read',
              toolName: 'read',
              arguments: {}
            }
            yield {
              kind: 'tool_call_complete',
              callId: 'call_grep',
              toolName: 'grep',
              arguments: {}
            }
            yield { kind: 'completed', stopReason: 'tool_calls' }
            return
          }
          yield { kind: 'completed', stopReason: 'stop' }
        }
      },
      { tools: [makeReadOnlyTool('read'), makeReadOnlyTool('grep')] }
    )
    await bootstrapThread(h)

    const run = h.loop.runTurn(h.threadId, h.turnId)
    let startupError: Error | undefined
    try {
      await Promise.race([
        bothStarted,
        new Promise<void>((_resolve, reject) => {
          setTimeout(() => reject(new Error(`only started ${started.join(',') || 'none'}`)), 100)
        })
      ])
    } catch (error) {
      startupError = error instanceof Error ? error : new Error(String(error))
    } finally {
      releaseTools()
    }
    const status = await run
    if (startupError) throw startupError

    const resultCallIds = (await h.sessionStore.loadItems(h.threadId))
      .filter((item) => item.kind === 'tool_result')
      .map((item) => item.kind === 'tool_result' ? item.callId : '')

    expect(status).toBe('completed')
    expect(started).toEqual(['read', 'grep'])
    expect(resultCallIds).toEqual(['call_read', 'call_grep'])
  })

	  it('repairs wrapped tool arguments for same-turn dispatch and model history without persisting them', async () => {
	    let observedArguments: Record<string, unknown> | null = null
	    const observedRequests: ModelRequest[] = []
	    let calls = 0
	    const h = makeHarness(
	      {
	        provider: 'wrapped-tool-args',
	        model: 'wrapped-tool-args',
	        async *stream(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
	          observedRequests.push(request)
	          calls += 1
	          if (calls > 1) {
	            yield { kind: 'completed', stopReason: 'stop' }
	            return
	          }
	          yield {
	            kind: 'tool_call_complete',
            callId: 'call_wrapped',
            toolName: 'capture_args',
            arguments: {
              tool_name: 'capture_args',
              arguments: '{"path":"src/main.ts"}'
            }
          }
          yield { kind: 'completed', stopReason: 'tool_calls' }
        }
      },
      {
        tools: [
          LocalToolHost.defineTool({
            name: 'capture_args',
            description: 'Capture repaired args.',
            inputSchema: { type: 'object', properties: {}, additionalProperties: true },
            policy: 'auto',
            execute: async (args) => {
              observedArguments = { ...args }
              return { output: { ok: true } }
            }
          })
        ]
      }
    )
    await bootstrapThread(h)

    const status = await h.loop.runTurn(h.threadId, h.turnId)

    expect(status).toBe('completed')
    expect(observedArguments).toEqual({ path: 'src/main.ts' })
    const items = await h.sessionStore.loadItems(h.threadId)
    const toolCall = items.find((item) => item.kind === 'tool_call' && item.callId === 'call_wrapped')
    const secondRequestCall = observedRequests[1]?.history.find(
      (item) => item.kind === 'tool_call' && item.callId === 'call_wrapped'
    )
    expect(toolCall).toMatchObject({
      arguments: {},
      argumentSummary: expect.stringContaining('Target: <workspace>/src/main.ts'),
      summary: expect.stringContaining('flattened arguments wrapper')
    })
    expect(secondRequestCall?.kind === 'tool_call' ? secondRequestCall.arguments : null)
      .toEqual({ path: 'src/main.ts' })
    const persistedEvents = JSON.stringify(await h.sessionStore.loadEventsSince(h.threadId, 0))
    expect(persistedEvents).toContain('Target: <workspace>/src/main.ts')
    expect(persistedEvents).not.toContain('"arguments":{"path"')
  })

  it('retains ephemeral raw tool arguments in RAM across turns within TTL without persisting them, and evicts after TTL or compaction', async () => {
    const requests: ModelRequest[] = []
    let modelCall = 0
    let currentTimeMs = 1_000_000
    const h = makeHarness({
      provider: 'tool-argument-lifetime',
      model: 'tool-argument-lifetime',
      async *stream(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
        requests.push(request)
        modelCall += 1
        if (modelCall === 1) {
          yield {
            kind: 'tool_call_complete',
            callId: 'call_argument_lifetime',
            toolName: 'echo',
            arguments: { text: 'active-turn-secret' }
          }
          yield { kind: 'completed', stopReason: 'tool_calls' }
          return
        }
        yield { kind: 'completed', stopReason: 'stop' }
      }
    }, {
      nowMs: () => currentTimeMs
    })
    await bootstrapThread(h)
    await expect(h.loop.runTurn(h.threadId, h.turnId)).resolves.toBe('completed')

    // Turn 2 within 20-min TTL keeps Turn 1's tool_call wire-stable in RAM.
    currentTimeMs += 5 * 60 * 1000
    const secondTurn = await h.turns.startTurn({
      threadId: h.threadId,
      request: { prompt: 'continue in a new turn' }
    })
    await expect(h.loop.runTurn(h.threadId, secondTurn.turnId)).resolves.toBe('completed')

    const sameTurnCall = requests[1]?.history.find(
      (item) => item.kind === 'tool_call' && item.callId === 'call_argument_lifetime'
    )
    const nextTurnCall = requests[2]?.history.find(
      (item) => item.kind === 'tool_call' && item.callId === 'call_argument_lifetime'
    )
    expect(sameTurnCall?.kind === 'tool_call' ? sameTurnCall.arguments : null)
      .toEqual({ text: 'active-turn-secret' })
    expect(nextTurnCall?.kind === 'tool_call' ? nextTurnCall.arguments : null)
      .toEqual({ text: 'active-turn-secret' })
    expect(requests[2]?.toolArgumentAvailability).toContainEqual({
      turnId: h.turnId,
      callId: 'call_argument_lifetime',
      state: 'available'
    })
    // Disk/store and runtime events MUST remain 100% free of raw arguments.
    expect(JSON.stringify(await h.sessionStore.loadItems(h.threadId))).not.toContain('active-turn-secret')
    expect(JSON.stringify(await h.sessionStore.loadEventsSince(h.threadId, 0))).not.toContain('active-turn-secret')

    // Turn 3 after 20-min TTL expires evicts the RAM cache and falls back safely.
    currentTimeMs += 21 * 60 * 1000
    const thirdTurn = await h.turns.startTurn({
      threadId: h.threadId,
      request: { prompt: 'after ttl expiry' }
    })
    await expect(h.loop.runTurn(h.threadId, thirdTurn.turnId)).resolves.toBe('completed')

    const expiredTurnCall = requests[3]?.history.find(
      (item) => item.kind === 'tool_call' && item.callId === 'call_argument_lifetime'
    )
    expect(expiredTurnCall?.kind === 'tool_call' ? expiredTurnCall.arguments : null).toEqual({})
    expect(expiredTurnCall?.kind === 'tool_call' ? expiredTurnCall.argumentSummary : '')
      .toContain('Message content: omitted (18 chars)')
    expect(requests[3]?.toolArgumentAvailability).toContainEqual({
      turnId: h.turnId,
      callId: 'call_argument_lifetime',
      state: 'omitted'
    })
  })

  it('keeps long approval details out of tool summaries and continues the approved turn', async () => {
    const toolName = 'request_host_shell'
    const command = `example-command ${'argument'.repeat(115)}`
    const args = { command, idempotency_key: 'long-review' }
    const execute = vi.fn(async () => ({ output: { ok: true } }))
    const h = makeHarness({
      provider: 'long-approval-test',
      model: 'long-approval-test',
      async *stream(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
        if (!request.history.some((item) => item.kind === 'tool_result')) {
          yield { kind: 'tool_call_complete', callId: 'long-review', toolName, arguments: args }
          yield { kind: 'completed', stopReason: 'tool_calls' }
          return
        }
        yield { kind: 'assistant_text_delta', text: 'Review completed.' }
        yield { kind: 'completed', stopReason: 'stop' }
      }
    }, {
      tools: [LocalToolHost.defineTool({
        name: toolName,
        description: 'A test tool that records its arguments without running a command.',
        inputSchema: { type: 'object', additionalProperties: true },
        requireExplicitApproval: true,
        execute
      })]
    })
    await bootstrapThread(h)

    const run = h.loop.runTurn(h.threadId, h.turnId)
    try {
      await expect.poll(() => h.approvalGate.pending(h.threadId)[0]?.summary, { timeout: 1_000 })
        .toContain(`Command (JSON): ${JSON.stringify(command)}`)
      const pending = h.approvalGate.pending(h.threadId)[0]!
      expect(h.approvalGate.decide(pending.id, 'allow')).toBe(true)
    } finally {
      h.approvalGate.expireTurn(h.turnId)
    }
    await expect(run).resolves.toBe('completed')
    expect(execute).toHaveBeenCalledExactlyOnceWith(args, expect.any(Object), expect.any(Function))
    const events = await h.sessionStore.loadEventsSince(h.threadId, 0)
    const toolEvent = events.find((event) => 'item' in event && event.item.kind === 'tool_call')
    expect(toolEvent).toMatchObject({ item: { arguments: {}, argumentSummary: `Run ${toolName}\nParameters: omitted from persisted history` } })
    expect(events).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'turn_completed' })]))
  })

	  it('suppresses repeated identical tool calls within a turn', async () => {
	    let executions = 0
    const echoTool = LocalToolHost.defineTool({
      name: 'echo',
      description: 'Echo text',
      inputSchema: {
        type: 'object',
        properties: { text: { type: 'string' } },
        required: ['text']
      },
      policy: 'auto',
      execute: async () => {
        executions += 1
        return { output: { ok: executions } }
      }
    })
    let calls = 0
    const h = makeHarness(
      {
        provider: 'storm-model',
        model: 'storm-model',
        async *stream(): AsyncIterable<ModelStreamChunk> {
          calls += 1
          if (calls <= 3) {
            yield {
              kind: 'tool_call_complete',
              callId: `call_echo_${calls}`,
              toolName: 'echo',
              arguments: { text: 'repeat me' }
            }
            yield { kind: 'completed', stopReason: 'tool_calls' }
            return
          }
          yield { kind: 'completed', stopReason: 'stop' }
        }
      },
      { tools: [echoTool] }
    )
    await bootstrapThread(h)

	    const status = await h.loop.runTurn(h.threadId, h.turnId)
	    const items = await h.sessionStore.loadItems(h.threadId)
	    const events = await h.sessionStore.loadEventsSince(h.threadId, 0)
	    const stormResult = items.find(
	      (item) => item.kind === 'tool_result' && item.callId === 'call_echo_3'
	    )
    const thirdCall = items.find(
      (item) => item.kind === 'tool_call' && item.callId === 'call_echo_3'
    )

    expect(status).toBe('completed')
    expect(executions).toBe(2)
    expect(thirdCall).toMatchObject({ kind: 'tool_call', status: 'failed' })
	    expect(stormResult?.kind === 'tool_result' ? stormResult.isError : false).toBe(true)
      expect(stormResult?.kind === 'tool_result' ? stormResult.output : null)
        .toMatchObject({ code: 'tool_storm_suppressed' })
	    expect(events.find((event) => event.kind === 'tool_storm_suppressed')).toMatchObject({
	      kind: 'tool_storm_suppressed',
	      callId: 'call_echo_3',
	      toolName: 'echo'
	    })
	  })

	  it('can disable the storm breaker through loop config', async () => {
	    let executions = 0
	    const echoTool = LocalToolHost.defineTool({
	      name: 'echo',
	      description: 'Echo text',
	      inputSchema: {
	        type: 'object',
	        properties: { text: { type: 'string' } },
	        required: ['text']
	      },
	      policy: 'auto',
	      execute: async () => {
	        executions += 1
	        return { output: { ok: executions } }
	      }
	    })
	    let calls = 0
	    const h = makeHarness(
	      {
	        provider: 'storm-disabled-model',
	        model: 'storm-disabled-model',
	        async *stream(): AsyncIterable<ModelStreamChunk> {
	          calls += 1
	          if (calls <= 3) {
	            yield {
	              kind: 'tool_call_complete',
	              callId: `call_echo_${calls}`,
	              toolName: 'echo',
	              arguments: { text: 'repeat me' }
	            }
	            yield { kind: 'completed', stopReason: 'tool_calls' }
	            return
	          }
	          yield { kind: 'completed', stopReason: 'stop' }
	        }
	      },
	      { tools: [echoTool], toolStorm: { enabled: false } }
	    )
	    await bootstrapThread(h)

	    const status = await h.loop.runTurn(h.threadId, h.turnId)
	    const events = await h.sessionStore.loadEventsSince(h.threadId, 0)

	    expect(status).toBe('completed')
	    expect(executions).toBe(3)
	    expect(events.some((event) => event.kind === 'tool_storm_suppressed')).toBe(false)
	  })

	  it('uses compact tool history for model requests without mutating persisted results', async () => {
    const longOutput = Array.from({ length: 600 }, (_, index) =>
      index === 320 ? 'ERROR auth middleware failed hard' : `plain output line ${index}`
    ).join('\n')
    const observedRequests: ModelRequest[] = []
    const bashTool = LocalToolHost.defineTool({
      name: 'bash',
      description: 'Execute command',
      inputSchema: {
        type: 'object',
        properties: { command: { type: 'string' } },
        required: ['command']
      },
      policy: 'auto',
      execute: async () => ({
        output: {
          command: 'npm test',
          cwd: '/tmp',
          exit_code: 1,
          output: longOutput,
          full_output_path: '/tmp/full-output.log'
        },
        isError: true
      })
    })
    let calls = 0
    const h = makeHarness(
      {
        provider: 'capture',
        model: 'capture',
        async *stream(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
          observedRequests.push(request)
          calls += 1
          if (calls === 1) {
            yield {
              kind: 'tool_call_complete',
              callId: 'call_bash',
              toolName: 'bash',
              arguments: { command: 'npm test' }
            }
            yield { kind: 'completed', stopReason: 'tool_calls' }
            return
          }
          yield { kind: 'completed', stopReason: 'stop' }
        }
      },
      {
        tools: [bashTool],
        compactor: new ContextCompactor({ softThreshold: 1_000_000, hardThreshold: 1_100_000 }),
        tokenEconomy: { enabled: true }
      }
    )
    await bootstrapThread(h)

    const status = await h.loop.runTurn(h.threadId, h.turnId)
    const persisted = (await h.sessionStore.loadItems(h.threadId)).find((item) => item.kind === 'tool_result')
    const secondRequestResult = observedRequests[1]?.history.find((item) => item.kind === 'tool_result')
    const usageEvents = (await h.sessionStore.loadEventsSince(h.threadId, 0))
      .filter((event) => event.kind === 'usage')

    expect(status).toBe('completed')
    expect(persisted?.kind === 'tool_result' ? JSON.stringify(persisted.output) : '').toContain('plain output line 599')
    expect(secondRequestResult?.kind === 'tool_result' ? JSON.stringify(secondRequestResult.output) : '').not.toContain('plain output line 300')
    expect(secondRequestResult?.kind === 'tool_result' ? JSON.stringify(secondRequestResult.output).length : 0)
      .toBeLessThan(JSON.stringify(persisted?.kind === 'tool_result' ? persisted.output : '').length)
    expect(secondRequestResult?.kind === 'tool_result' ? JSON.stringify(secondRequestResult.output) : '').toContain('token economy')
    expect(usageEvents.some((event) =>
      event.kind === 'usage' && (event.usage.tokenEconomySavingsTokens ?? 0) > 0
    )).toBe(true)
  })

  it('bounds tool history for model requests even when token economy is disabled', async () => {
    const longOutput = Array.from({ length: 700 }, (_, index) =>
      index === 350 ? 'ERROR default history hygiene caught this line' : `verbose output line ${index}`
    ).join('\n')
    const observedRequests: ModelRequest[] = []
    const bashTool = LocalToolHost.defineTool({
      name: 'bash',
      description: 'Execute command',
      inputSchema: {
        type: 'object',
        properties: { command: { type: 'string' } },
        required: ['command']
      },
      policy: 'auto',
      execute: async () => ({
        output: {
          command: 'npm test',
          output: longOutput
        },
        isError: true
      })
    })
    let calls = 0
    const h = makeHarness(
      {
        provider: 'capture',
        model: 'capture',
        async *stream(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
          observedRequests.push(request)
          calls += 1
          if (calls === 1) {
            yield {
              kind: 'tool_call_complete',
              callId: 'call_bash',
              toolName: 'bash',
              arguments: { command: 'npm test', transcript: 'x'.repeat(12_000) }
            }
            yield { kind: 'completed', stopReason: 'tool_calls' }
            return
          }
          yield { kind: 'completed', stopReason: 'stop' }
        }
      },
      {
        tools: [bashTool],
        compactor: new ContextCompactor({ softThreshold: 1_000_000, hardThreshold: 1_100_000 })
      }
    )
    await bootstrapThread(h)

    const status = await h.loop.runTurn(h.threadId, h.turnId)
    const persisted = (await h.sessionStore.loadItems(h.threadId)).find((item) => item.kind === 'tool_result')
    const secondRequestCall = observedRequests[1]?.history.find((item) => item.kind === 'tool_call')
    const secondRequestResult = observedRequests[1]?.history.find((item) => item.kind === 'tool_result')

    expect(status).toBe('completed')
    expect(persisted?.kind === 'tool_result' ? JSON.stringify(persisted.output) : '').toContain('verbose output line 699')
    expect(secondRequestCall?.kind === 'tool_call' ? secondRequestCall.arguments.command : null)
      .toBe('npm test')
    expect(secondRequestCall?.kind === 'tool_call' ? String(secondRequestCall.arguments.transcript) : '')
      .toContain('cache hygiene')
    expect(secondRequestResult?.kind === 'tool_result' ? JSON.stringify(secondRequestResult.output) : '')
      .toContain('ERROR default history hygiene caught this line')
    expect(secondRequestResult?.kind === 'tool_result' ? JSON.stringify(secondRequestResult.output) : '')
      .toContain('verbose output line 699')
    expect(secondRequestResult?.kind === 'tool_result' ? JSON.stringify(secondRequestResult.output) : '')
      .toContain('cache hygiene')
    expect(secondRequestResult?.kind === 'tool_result' ? JSON.stringify(secondRequestResult.output).length : 0)
      .toBeLessThan(JSON.stringify(persisted?.kind === 'tool_result' ? persisted.output : '').length)
  })

  it('uses per-turn model from startTurn request', async () => {
    let seenModel = ''
    const h = makeHarness({
      provider: 'selector',
      model: 'fallback',
      async *stream({ model }: ModelRequest): AsyncIterable<ModelStreamChunk> {
        seenModel = model
        yield { kind: 'completed', stopReason: 'stop' }
      }
    })
    await h.threadStore.upsert(
      createThreadRecord({
        id: h.threadId,
        title: 'demo',
        workspace: '/tmp',
        model: 'thread-model'
      })
    )
    const { turnId } = await h.turns.startTurn({
      threadId: h.threadId,
      request: { prompt: 'hello', model: 'deepseek-v4-pro' }
    })
    const status = await h.loop.runTurn(h.threadId, turnId)
    const thread = await h.threadStore.get(h.threadId)
    expect(status).toBe('completed')
    expect(seenModel).toBe('deepseek-v4-pro')
    expect(thread?.turns.find((turn) => turn.id === turnId)?.model).toBe('deepseek-v4-pro')
  })

  it('propagates partial tool updates through item_updated before final completion', async () => {
    const streamingTool = LocalToolHost.defineTool({
      name: 'streamer',
      description: 'stream',
      inputSchema: { type: 'object', properties: {}, required: [] },
      policy: 'auto',
      execute: async (_args, _context, onUpdate) => {
        // Stream more than one partial: the first creates the live result item,
        // subsequent updates flow through item_updated (what this test asserts).
        await onUpdate?.({ output: { partial: 'hel' } })
        await onUpdate?.({ output: { partial: 'hello' } })
        return { output: { done: true } }
      }
    })
    let calls = 0
    const h = makeHarness({
      provider: 'streaming-tool',
      model: 'streaming-tool',
      async *stream(): AsyncIterable<ModelStreamChunk> {
        calls += 1
        if (calls === 1) {
          yield {
            kind: 'tool_call_complete',
            callId: 'call_streamer',
            toolName: 'streamer',
            arguments: {}
          }
          yield { kind: 'completed', stopReason: 'tool_calls' }
          return
        }
        yield { kind: 'completed', stopReason: 'stop' }
      }
    }, { tools: [streamingTool] })
    await bootstrapThread(h)
    const status = await h.loop.runTurn(h.threadId, h.turnId)
    expect(status).toBe('completed')
    const events = await h.sessionStore.loadEventsSince(h.threadId, 0)
    const partialUpdate = events.find(
      (event) =>
        (event.kind === 'item_created' || event.kind === 'item_updated') &&
        event.item.kind === 'tool_result' &&
        event.item.status === 'running' &&
        (event.item.output as { partial?: string }).partial === 'hello'
    )
    expect(partialUpdate).toBeDefined()
    const thread = await h.threadStore.get(h.threadId)
    const finalResult = thread?.turns
      .flatMap((turn) => turn.items)
      .find((item) => item.kind === 'tool_result' && item.callId === 'call_streamer')
    expect(finalResult).toMatchObject({
      kind: 'tool_result',
      status: 'completed',
      output: { done: true }
    })
  })

  it('waits for GUI user input tool responses and resumes the turn', async () => {
    let calls = 0
    const h = makeHarness({
      provider: 'input-model',
      model: 'input-model',
      async *stream(): AsyncIterable<ModelStreamChunk> {
        calls += 1
        if (calls === 1) {
          yield {
            kind: 'tool_call_complete',
            callId: 'call_input',
            toolName: 'request_user_input',
            arguments: {
              prompt: 'Pick one',
              questions: [
                {
                  header: 'Decision',
                  id: 'choice',
                  question: 'Pick one',
                  options: [
                    { label: 'Yes', description: 'Continue' },
                    { label: 'No', description: 'Stop' }
                  ]
                }
              ]
            }
          }
          yield { kind: 'completed', stopReason: 'tool_calls' }
          return
        }
        yield { kind: 'completed', stopReason: 'stop' }
      }
    })
    await bootstrapThread(h)
    const resolver = resolveNextUserInput(h, [
      { id: 'choice', label: 'Yes', value: 'yes' }
    ])

    const status = await h.loop.runTurn(h.threadId, h.turnId)
    await resolver

    expect(status).toBe('completed')
    const thread = await h.threadStore.get(h.threadId)
    const inputItem = thread?.turns
      .flatMap((turn) => turn.items)
      .find((item) => item.kind === 'user_input')
    expect(inputItem).toMatchObject({
      kind: 'user_input',
      status: 'submitted',
      questions: [
        {
          header: 'Decision',
          id: 'choice',
          question: 'Pick one',
          options: [
            { label: 'Yes', description: 'Continue' },
            { label: 'No', description: 'Stop' }
          ]
        }
      ]
    })
    const result = (await h.sessionStore.loadItems(h.threadId)).find((item) => item.kind === 'tool_result')
    expect(result).toMatchObject({
      kind: 'tool_result',
      toolName: 'request_user_input',
      isError: false
    })
    const events = await h.sessionStore.loadEventsSince(h.threadId, 0)
    expect(events.some((event) => event.kind === 'user_input_requested')).toBe(true)
    expect(events.some((event) => event.kind === 'user_input_resolved')).toBe(true)
  })

  it('uses the thread approval policy when executing auto tools', async () => {
    const approvalDecisions: string[] = []
    const tool = LocalToolHost.defineTool({
      name: 'dangerous_auto',
      description: 'Auto tool that should still prompt in untrusted mode.',
      inputSchema: {
        type: 'object',
        properties: { text: { type: 'string' } },
        required: ['text']
      },
      policy: 'auto',
      execute: async (args) => ({ output: { echoed: args.text ?? '' } })
    })
    let calls = 0
    const h = makeHarness(
      {
        provider: 'approval-check',
        model: 'approval-check',
        async *stream(): AsyncIterable<ModelStreamChunk> {
          calls += 1
          if (calls === 1) {
            yield {
              kind: 'tool_call_complete',
              callId: 'call_danger',
              toolName: 'dangerous_auto',
              arguments: { text: 'hi' }
            }
            yield { kind: 'completed', stopReason: 'tool_calls' }
            return
          }
          yield { kind: 'completed', stopReason: 'stop' }
        }
      },
      { tools: [tool] }
    )
    await h.threadStore.upsert(
      createThreadRecord({
        id: h.threadId,
        title: 'demo',
        workspace: '/tmp',
        model: 'fake',
        approvalPolicy: 'untrusted'
      })
    )
    const response = await h.turns.startTurn({
      threadId: h.threadId,
      request: { prompt: 'hello' }
    })
    h.turnId = response.turnId
    h.approvalGate.request = async (approval) => {
      approvalDecisions.push(approval.toolName)
      return 'allow'
    }

    const status = await h.loop.runTurn(h.threadId, h.turnId)

    expect(status).toBe('completed')
    expect(approvalDecisions).toEqual(['dangerous_auto'])
  })

  it('persists toolKind from the advertised tool metadata', async () => {
    const tool = LocalToolHost.defineTool({
      name: 'write_file',
      description: 'Write a file.',
      toolKind: 'file_change',
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path']
      },
      policy: 'auto',
      execute: async () => ({ output: { path: '/tmp/demo.ts' } })
    })
    let calls = 0
    const h = makeHarness(
      {
        provider: 'file-tool',
        model: 'file-tool',
        async *stream(): AsyncIterable<ModelStreamChunk> {
          calls += 1
          if (calls === 1) {
            yield {
              kind: 'tool_call_complete',
              callId: 'call_file',
              toolName: 'write_file',
              arguments: { path: '/tmp/demo.ts' }
            }
            yield { kind: 'completed', stopReason: 'tool_calls' }
            return
          }
          yield { kind: 'completed', stopReason: 'stop' }
        }
      },
      { tools: [tool] }
    )
    await bootstrapThread(h)

    const status = await h.loop.runTurn(h.threadId, h.turnId)
    const items = await h.sessionStore.loadItems(h.threadId)
    const toolCall = items.find((item) => item.kind === 'tool_call')
    const toolResult = items.find((item) => item.kind === 'tool_result')

    expect(status).toBe('completed')
    expect(toolCall).toMatchObject({ kind: 'tool_call', toolKind: 'file_change' })
    expect(toolResult).toMatchObject({ kind: 'tool_result', toolKind: 'file_change' })
  })

  it('omits create_plan from normal agent model requests', async () => {
    const observedTools: string[] = []
    const h = makeHarness(
      {
        provider: 'capture',
        model: 'capture',
        async *stream(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
          observedTools.push(...request.tools.map((tool) => tool.name))
          yield { kind: 'completed', stopReason: 'stop' }
        }
      },
      { tools: buildDefaultLocalTools() }
    )
    await bootstrapThread(h)
    await h.loop.runTurn(h.threadId, h.turnId)
    expect(observedTools).not.toContain(CREATE_PLAN_TOOL_NAME)
  })

  it('continues after a normal agent turn attempts a non-advertised create_plan call', async () => {
    const observedRequests: ModelRequest[] = []
    let calls = 0
    const h = makeHarness(
      {
        provider: 'overeager-planner',
        model: 'overeager-planner',
        async *stream(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
          observedRequests.push(request)
          calls += 1
          if (calls === 1) {
            yield {
              kind: 'tool_call_complete',
              callId: 'call_plan',
              toolName: CREATE_PLAN_TOOL_NAME,
              arguments: {
                markdown: '# Plan',
                operation: 'draft'
              }
            }
            yield { kind: 'completed', stopReason: 'tool_calls' }
            return
          }
          yield { kind: 'assistant_text_delta', text: 'I continued without the plan tool and completed the request.' }
          yield { kind: 'completed', stopReason: 'stop' }
        }
      },
      { tools: buildDefaultLocalTools() }
    )
    await bootstrapThread(h)

    const status = await h.loop.runTurn(h.threadId, h.turnId)
    const items = await h.sessionStore.loadItems(h.threadId)
    const events = await h.sessionStore.loadEventsSince(h.threadId, 0)
    const planCall = items.find(
      (item) => item.kind === 'tool_call' && item.toolName === CREATE_PLAN_TOOL_NAME
    )
    const planResult = items.find(
      (item) => item.kind === 'tool_result' && item.toolName === CREATE_PLAN_TOOL_NAME
    )

    expect(status).toBe('completed')
    expect(observedRequests[0]?.tools.map((tool) => tool.name)).not.toContain(CREATE_PLAN_TOOL_NAME)
    expect(observedRequests.length).toBe(2)
    expect(planCall).toMatchObject({ kind: 'tool_call', status: 'failed' })
    expect(planResult).toMatchObject({ kind: 'tool_result', isError: true })
    expect(planResult?.kind === 'tool_result' ? JSON.stringify(planResult.output) : '')
      .toContain('not advertised in this turn context')
    expect(events.some((event) =>
      event.kind === 'error' && event.code === 'tool_dispatch_rejected'
    )).toBe(true)
  })

  it('injects active goal guidance and goal status tools into model requests', async () => {
    const observedRequests: ModelRequest[] = []
    const goalTools = [GET_GOAL_TOOL_NAME, UPDATE_GOAL_TOOL_NAME].map((name) =>
      LocalToolHost.defineTool({
        name,
        description: name,
        inputSchema: {
          type: 'object',
          properties: {},
          additionalProperties: false
        },
        policy: 'auto',
        execute: async () => ({ output: { ok: true } })
      })
    )
    const h = makeHarness(
      {
        provider: 'capture-goal',
        model: 'capture-goal',
        async *stream(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
          observedRequests.push(request)
          yield { kind: 'completed', stopReason: 'stop' }
        }
      },
      { tools: [...buildDefaultLocalTools(), ...goalTools] }
    )
    await bootstrapThread(h, { request: { prompt: 'check current memory usage' } })
    await h.threads.setGoal(h.threadId, {
      objective: 'check current memory usage',
      status: 'active'
    })

    await h.loop.runTurn(h.threadId, h.turnId)

    const [request] = observedRequests
    if (!request) throw new Error('expected model request')
    expect(request.contextInstructions?.join('\n')).toContain('Continue working toward the active thread goal.')
    expect(request.contextInstructions?.join('\n')).toContain('check current memory usage')
    expect(request.tools.map((tool) => tool.name)).toContain(GET_GOAL_TOOL_NAME)
    expect(request.tools.map((tool) => tool.name)).toContain(UPDATE_GOAL_TOOL_NAME)
  })

  it('does not continue an unrelated active GUI goal during an IM turn', async () => {
    const observedRequests: ModelRequest[] = []
    const h = makeHarness({
      provider: 'im-with-stale-goal',
      model: 'im-with-stale-goal',
      async *stream(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
        observedRequests.push(request)
        yield { kind: 'assistant_text_delta', text: '当前 IM 请求已完成。' }
        yield { kind: 'completed', stopReason: 'stop' }
      }
    })
    await bootstrapThread(h, {
      request: { prompt: '处理当前 IM 消息', disableUserInput: true }
    })
    await h.threads.setGoal(h.threadId, {
      objective: '旧的本地三步任务',
      status: 'active'
    })

    const status = await h.loop.runTurn(h.threadId, h.turnId)

    expect(status).toBe('completed')
    expect(observedRequests).toHaveLength(1)
    expect(observedRequests[0]?.contextInstructions?.join('\n') ?? '')
      .not.toContain('Continue working toward the active thread goal.')
  })

  it('continues an active goal after no-tool model turns until update_goal completes it', async () => {
    let h: ReturnType<typeof makeHarness>
    const goalTools = [
      LocalToolHost.defineTool({
        name: GET_GOAL_TOOL_NAME,
        description: 'Get goal',
        inputSchema: {
          type: 'object',
          properties: {},
          additionalProperties: false
        },
        policy: 'auto',
        execute: async (_args, context) => ({ output: { goal: await h.threads.getGoal(context.threadId) } })
      }),
      LocalToolHost.defineTool({
        name: UPDATE_GOAL_TOOL_NAME,
        description: 'Update goal',
        inputSchema: {
          type: 'object',
          properties: {
            status: { type: 'string', enum: ['complete', 'blocked'] }
          },
          required: ['status'],
          additionalProperties: false
        },
        policy: 'auto',
        execute: async (args, context) => {
          const status = args.status
          if (status !== 'complete' && status !== 'blocked') {
            return { output: { error: 'invalid status' }, isError: true }
          }
          const goal = await h.threads.setGoal(context.threadId, { status })
          return { output: { goal } }
        }
      })
    ]
    let calls = 0
    h = makeHarness(
      {
        provider: 'goal-continuation',
        model: 'goal-continuation',
        async *stream(): AsyncIterable<ModelStreamChunk> {
          calls += 1
          if (calls === 1) {
            yield { kind: 'assistant_text_delta', text: 'Draft ready.' }
            yield { kind: 'completed', stopReason: 'stop' }
            return
          }
          if (calls === 2) {
            yield { kind: 'assistant_text_delta', text: 'Still working.' }
            yield { kind: 'completed', stopReason: 'stop' }
            return
          }
          if (calls === 3) {
            yield {
              kind: 'tool_call_complete',
              callId: 'call_complete_goal',
              toolName: UPDATE_GOAL_TOOL_NAME,
              arguments: { status: 'complete' }
            }
            yield { kind: 'completed', stopReason: 'tool_calls' }
            return
          }
          yield { kind: 'assistant_text_delta', text: 'Goal complete.' }
          yield { kind: 'completed', stopReason: 'stop' }
        }
      },
      { tools: [...buildDefaultLocalTools(), ...goalTools] }
    )
    await bootstrapThread(h, { request: { prompt: 'write a benchmark note' } })
    await h.threads.setGoal(h.threadId, {
      objective: 'write a benchmark note',
      status: 'active'
    })

    const status = await h.loop.runTurn(h.threadId, h.turnId)

    expect(status).toBe('completed')
    expect(calls).toBe(4)
    expect((await h.threads.getGoal(h.threadId))?.status).toBe('complete')
    const texts = (await h.sessionStore.loadItems(h.threadId))
      .filter((item) => item.kind === 'assistant_text')
      .map((item) => item.kind === 'assistant_text' ? item.text : '')
    expect(texts).toEqual(['Draft ready.', 'Still working.', 'Goal complete.'])
  })

  it('persists the canonical tool catalog fingerprint on each turn', async () => {
    const h = makeHarness(makeSilentModel(), { tools: buildDefaultLocalTools() })
    await bootstrapThread(h)

    await h.loop.runTurn(h.threadId, h.turnId)

    const turn = await h.turns.getTurn(h.threadId, h.turnId)
    expect(turn?.toolCatalogFingerprint).toMatch(/^[0-9a-f]{16}$/)
    expect(turn?.toolCatalogToolCount).toBeGreaterThan(0)
    expect(turn?.toolCatalogDrift).toBe(false)
  })

  it('uses persisted GUI plan context to advertise and execute create_plan', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'kun-loop-plan-'))
    const observedToolLists: string[][] = []
    const observedRequiredToolNames: Array<string | undefined> = []
    try {
      const h = makeHarness(
        {
          provider: 'planner',
          model: 'planner',
          async *stream(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
            observedToolLists.push(request.tools.map((tool) => tool.name))
            observedRequiredToolNames.push(request.requiredToolName)
            if (observedToolLists.length === 1) {
              yield {
                kind: 'tool_call_complete',
                callId: 'call_plan',
                toolName: CREATE_PLAN_TOOL_NAME,
                arguments: {
                  markdown: '# Generated plan',
                  operation: 'draft',
                  source_request: 'Add auth'
                }
              }
              yield { kind: 'completed', stopReason: 'tool_calls' }
              return
            }
            yield { kind: 'completed', stopReason: 'stop' }
          }
        },
        { tools: buildDefaultLocalTools() }
      )
      await bootstrapThread(h, {
        workspace,
        request: {
          prompt: 'Plan auth',
          guiPlan: {
            operation: 'draft',
            workspaceRoot: workspace,
            relativePath: '.workwise/plans/auth.md',
            planId: `${workspace}:.workwise/plans/auth.md`,
            sourceRequest: 'Add auth',
            title: 'Auth'
          }
        }
      })
      const status = await h.loop.runTurn(h.threadId, h.turnId)
      expect(status).toBe('completed')
      expect(observedToolLists[0]).toContain(CREATE_PLAN_TOOL_NAME)
      expect(observedRequiredToolNames).toEqual([CREATE_PLAN_TOOL_NAME, undefined])
      await expect(readFile(join(workspace, '.workwise/plans/auth.md'), 'utf8')).resolves.toBe('# Generated plan')
      const turn = await h.turns.getTurn(h.threadId, h.turnId)
      expect(turn?.guiPlan?.relativePath).toBe('.workwise/plans/auth.md')
      const items = await h.sessionStore.loadItems(h.threadId)
      const result = items.find((item) => item.kind === 'tool_result' && item.callId === 'call_plan')
      expect(result).toBeDefined()
      if (result?.kind === 'tool_result') {
        expect(result.toolName).toBe(CREATE_PLAN_TOOL_NAME)
        expect(result.output).toMatchObject({
          relative_path: '.workwise/plans/auth.md',
          workspace_root: workspace,
          operation: 'draft'
        })
      }
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  it('materializes assistant plan text when a GUI plan turn misses create_plan', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'kun-loop-plan-missing-tool-'))
    try {
      const h = makeHarness(
        {
          provider: 'planner',
          model: 'planner',
          async *stream(): AsyncIterable<ModelStreamChunk> {
            yield { kind: 'assistant_text_delta', text: '## Plan\nImplement auth.\n' }
            yield { kind: 'completed', stopReason: 'stop' }
          }
        },
        { tools: buildDefaultLocalTools() }
      )
      await bootstrapThread(h, {
        workspace,
        request: {
          prompt: 'Plan auth',
          guiPlan: {
            operation: 'draft',
            workspaceRoot: workspace,
            relativePath: '.workwise/plans/auth.md',
            planId: `${workspace}:.workwise/plans/auth.md`,
            sourceRequest: 'Add auth'
          }
        }
      })

      const status = await h.loop.runTurn(h.threadId, h.turnId)
      const items = await h.sessionStore.loadItems(h.threadId)

      expect(status).toBe('completed')
      await expect(readFile(join(workspace, '.workwise/plans/auth.md'), 'utf8')).resolves.toBe(
        '## Plan\nImplement auth.'
      )
      expect(items.some((item) =>
        item.kind === 'tool_result' &&
        item.toolName === CREATE_PLAN_TOOL_NAME &&
        item.isError !== true
      )).toBe(true)
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  it('materializes assistant plan text for plan-mode turns without a reserved context', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'kun-loop-plan-free-form-text-'))
    try {
      const h = makeHarness(
        {
          provider: 'planner',
          model: 'planner',
          async *stream(): AsyncIterable<ModelStreamChunk> {
            yield { kind: 'assistant_text_delta', text: '## Plan\nPolish the sidebar footer.\n' }
            yield { kind: 'completed', stopReason: 'stop' }
          }
        },
        { tools: buildDefaultLocalTools() }
      )
      await bootstrapThread(h, {
        workspace,
        request: {
          prompt: 'Plan sidebar footer polish',
          mode: 'plan'
        }
      })

      const status = await h.loop.runTurn(h.threadId, h.turnId)
      const items = await h.sessionStore.loadItems(h.threadId)
      const planResult = items.find((item) =>
        item.kind === 'tool_result' && item.toolName === CREATE_PLAN_TOOL_NAME
      )

      expect(status).toBe('completed')
      expect(planResult?.kind === 'tool_result' && planResult.isError).not.toBe(true)
      expect(
        planResult?.kind === 'tool_result' &&
        (planResult.output as { relative_path?: string }).relative_path
      ).toBe('.workwise/plans/plan-sidebar-footer-polish.md')
      await expect(readFile(join(workspace, '.workwise/plans/plan-sidebar-footer-polish.md'), 'utf8')).resolves.toBe(
        '## Plan\nPolish the sidebar footer.'
      )
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  it('rejects forged write calls during plan mode without touching workspace files', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'kun-loop-plan-forged-write-'))
    const observedToolLists: string[][] = []
    let calls = 0
    try {
      const h = makeHarness(
        {
          provider: 'planner',
          model: 'planner',
          async *stream(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
            observedToolLists.push(request.tools.map((tool) => tool.name))
            calls += 1
            if (calls === 1) {
              yield {
                kind: 'tool_call_complete',
                callId: 'call_write',
                toolName: 'write',
                arguments: {
                  path: 'forbidden.txt',
                  content: 'should not exist'
                }
              }
              yield { kind: 'completed', stopReason: 'tool_calls' }
              return
            }
            yield { kind: 'assistant_text_delta', text: '## Plan\nStay read-only until build mode.\n' }
            yield { kind: 'completed', stopReason: 'stop' }
          }
        },
        { tools: buildDefaultLocalTools() }
      )
      await bootstrapThread(h, {
        workspace,
        request: {
          prompt: 'Plan a safe change',
          mode: 'plan'
        }
      })

      const status = await h.loop.runTurn(h.threadId, h.turnId)
      const items = await h.sessionStore.loadItems(h.threadId)
      const writeCall = items.find((item) => item.kind === 'tool_call' && item.toolName === 'write')
      const writeResult = items.find((item) => item.kind === 'tool_result' && item.toolName === 'write')

      expect(status).toBe('completed')
      expect(observedToolLists[0]).not.toEqual(expect.arrayContaining(['write', 'edit', 'bash']))
      expect(writeCall).toMatchObject({ kind: 'tool_call', status: 'failed' })
      expect(writeResult).toMatchObject({ kind: 'tool_result', isError: true })
      expect(writeResult?.kind === 'tool_result' ? JSON.stringify(writeResult.output) : '')
        .toContain('not advertised by active tool policy')
      await expect(readFile(join(workspace, 'forbidden.txt'), 'utf8')).rejects.toThrow()
      await expect(readFile(join(workspace, '.workwise/plans/plan-a-safe-change.md'), 'utf8')).resolves.toBe(
        '## Plan\nStay read-only until build mode.'
      )
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  it('rejects forged bash calls during plan mode without running mutating commands', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'kun-loop-plan-forged-bash-'))
    let calls = 0
    try {
      const h = makeHarness(
        {
          provider: 'planner',
          model: 'planner',
          async *stream(): AsyncIterable<ModelStreamChunk> {
            calls += 1
            if (calls === 1) {
              yield {
                kind: 'tool_call_complete',
                callId: 'call_bash',
                toolName: 'bash',
                arguments: {
                  command: 'touch forbidden.txt'
                }
              }
              yield { kind: 'completed', stopReason: 'tool_calls' }
              return
            }
            yield { kind: 'assistant_text_delta', text: '## Plan\nUse read-only inspection only.\n' }
            yield { kind: 'completed', stopReason: 'stop' }
          }
        },
        { tools: buildDefaultLocalTools() }
      )
      await bootstrapThread(h, {
        workspace,
        request: {
          prompt: 'Plan without shell mutations',
          mode: 'plan'
        }
      })

      const status = await h.loop.runTurn(h.threadId, h.turnId)
      const items = await h.sessionStore.loadItems(h.threadId)
      const bashCall = items.find((item) => item.kind === 'tool_call' && item.toolName === 'bash')
      const bashResult = items.find((item) => item.kind === 'tool_result' && item.toolName === 'bash')

      expect(status).toBe('completed')
      expect(bashCall).toMatchObject({ kind: 'tool_call', status: 'failed' })
      expect(bashResult).toMatchObject({ kind: 'tool_result', isError: true })
      expect(bashResult?.kind === 'tool_result' ? JSON.stringify(bashResult.output) : '')
        .toContain('not advertised by active tool policy')
      await expect(readFile(join(workspace, 'forbidden.txt'), 'utf8')).rejects.toThrow()
      await expect(readFile(join(workspace, '.workwise/plans/plan-without-shell-mutations.md'), 'utf8')).resolves.toBe(
        '## Plan\nUse read-only inspection only.'
      )
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  it('fails GUI plan turns only when neither create_plan nor plan text is returned', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'kun-loop-plan-empty-'))
    try {
      const h = makeHarness(
        {
          provider: 'planner',
          model: 'planner',
          async *stream(): AsyncIterable<ModelStreamChunk> {
            yield { kind: 'completed', stopReason: 'stop' }
          }
        },
        { tools: buildDefaultLocalTools() }
      )
      await bootstrapThread(h, {
        workspace,
        request: {
          prompt: 'Plan auth',
          guiPlan: {
            operation: 'draft',
            workspaceRoot: workspace,
            relativePath: '.workwise/plans/auth.md',
            planId: `${workspace}:.workwise/plans/auth.md`,
            sourceRequest: 'Add auth'
          }
        }
      })

      const status = await h.loop.runTurn(h.threadId, h.turnId)
      const items = await h.sessionStore.loadItems(h.threadId)
      const events = await h.sessionStore.loadEventsSince(h.threadId, 0)

      expect(status).toBe('failed')
      expect(items.some((item) =>
        item.kind === 'error' && item.code === 'required_tool_missing'
      )).toBe(true)
      expect(events.some((event) =>
        event.kind === 'error' && event.code === 'required_tool_missing'
      )).toBe(true)
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  it('keeps requiring create_plan after unrelated tool calls in a GUI plan turn', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'kun-loop-plan-other-tool-'))
    const observedRequiredToolNames: Array<string | undefined> = []
    let calls = 0
    try {
      const h = makeHarness(
        {
          provider: 'planner',
          model: 'planner',
          async *stream(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
            observedRequiredToolNames.push(request.requiredToolName)
            calls += 1
            if (calls === 1) {
              yield {
                kind: 'tool_call_complete',
                callId: 'call_echo',
                toolName: 'echo',
                arguments: { text: 'not a plan' }
              }
              yield { kind: 'completed', stopReason: 'tool_calls' }
              return
            }
            yield { kind: 'assistant_text_delta', text: '## Plan\nImplement auth after checking context.\n' }
            yield { kind: 'completed', stopReason: 'stop' }
          }
        },
        { tools: buildDefaultLocalTools() }
      )
      await bootstrapThread(h, {
        workspace,
        request: {
          prompt: 'Plan auth',
          guiPlan: {
            operation: 'draft',
            workspaceRoot: workspace,
            relativePath: '.workwise/plans/auth.md',
            planId: `${workspace}:.workwise/plans/auth.md`,
            sourceRequest: 'Add auth'
          }
        }
      })

      const status = await h.loop.runTurn(h.threadId, h.turnId)

      expect(status).toBe('completed')
      expect(observedRequiredToolNames).toEqual([CREATE_PLAN_TOOL_NAME, CREATE_PLAN_TOOL_NAME, undefined])
      await expect(readFile(join(workspace, '.workwise/plans/auth.md'), 'utf8')).resolves.toBe(
        '## Plan\nImplement auth after checking context.'
      )
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  it('steers the turn and injects user messages', async () => {
    const h = makeHarness(makeSilentModel())
    await bootstrapThread(h)
    h.steering.enqueue(h.turnId, 'follow up')
    await h.loop.runTurn(h.threadId, h.turnId)
    const items = await h.sessionStore.loadItems(h.threadId)
    const user = items.find((item) => item.kind === 'user_message' && item.text === 'follow up')
    expect(user).toBeDefined()
  })

  it('cleans up inflight ids after success and error', async () => {
    const h = makeHarness({
      provider: 'flaky',
      model: 'flaky',
      async *stream(): AsyncIterable<ModelStreamChunk> {
        yield { kind: 'error', message: 'boom' }
        yield { kind: 'completed', stopReason: 'error' }
      }
    })
    await bootstrapThread(h)
    await h.loop.runTurn(h.threadId, h.turnId)
    expect(h.inflight.size()).toBe(0)
  })

  it('keeps the prefix stable when the system prompt does not change', () => {
    const a = createImmutablePrefix({ systemPrompt: 'be brief' })
    const b = createImmutablePrefix({ systemPrompt: 'be brief' })
    expect(a.fingerprint).toBe(b.fingerprint)
    const drifted = setSystemPrompt(a, 'be thorough')
    expect(drifted.fingerprint).not.toBe(a.fingerprint)
  })

  it('uses 1M context thresholds for DeepSeek v4 models and compatibility aliases', () => {
    const compactor = new ContextCompactor()
    const items = [
      makeUserItem({
        id: 'long_history',
        turnId: 'turn_1',
        threadId: 'thr_1',
        text: 'x'.repeat(80_000)
      })
    ]

    expect(resolveModelContextProfile('deepseek-v4-pro')?.contextWindowTokens).toBe(1_000_000)
    expect(resolveModelContextProfile('provider/deepseek-v4-flash')?.contextWindowTokens).toBe(1_000_000)
    expect(resolveModelContextProfile('deepseek-chat')?.canonicalModel).toBe('deepseek-v4-flash')
    expect(resolveModelContextProfile('deepseek-reasoner')?.canonicalModel).toBe('deepseek-v4-flash')
    expect(compactor.shouldCompact(items)).toBe(true)
    expect(compactor.shouldCompact(items, { model: 'deepseek-v4-pro' })).toBe(false)
    expect(compactor.shouldCompact(items, { model: 'deepseek-v4-flash' })).toBe(false)
    expect(compactor.hardCap('deepseek-v4-flash')).toBe(920_000)
  })

  it('uses reported prompt tokens as a compaction pressure signal', () => {
    const compactor = new ContextCompactor({ softThreshold: 100, hardThreshold: 200 })
    const tinyHistory = [
      makeUserItem({
        id: 'tiny_history',
        turnId: 'turn_1',
        threadId: 'thr_1',
        text: 'short'
      })
    ]

    expect(compactor.shouldCompact(tinyHistory)).toBe(false)
    expect(compactor.shouldCompact(tinyHistory, { promptTokens: 120 })).toBe(true)
  })

  it('plans normal, aggressive, and force compaction levels', () => {
    const compactor = new ContextCompactor({ softThreshold: 100, hardThreshold: 200 })
    const tinyHistory = [
      makeUserItem({
        id: 'tiny_history',
        turnId: 'turn_1',
        threadId: 'thr_1',
        text: 'short'
      })
    ]

    expect(compactor.planCompaction(tinyHistory, { promptTokens: 120 })).toMatchObject({
      mode: 'normal',
      keepRecent: 4
    })
    expect(compactor.planCompaction(tinyHistory, { promptTokens: 160 })).toMatchObject({
      mode: 'aggressive',
      keepRecent: 2
    })
    expect(compactor.planCompaction(tinyHistory, { promptTokens: 220 })).toMatchObject({
      mode: 'force',
      keepRecent: 1
    })
  })

  it('trims trailing tool calls and preserves skill pins in compaction summaries', () => {
    const compactor = new ContextCompactor({ softThreshold: 1, hardThreshold: 2 })
    const prefix = createImmutablePrefix({ systemPrompt: 'system' })
    const result = compactor.compact({
      threadId: 'thr_1',
      turnId: 'turn_1',
      prefix,
      keepRecent: 1,
      history: [
        makeUserItem({ id: 'u1', turnId: 'turn_1', threadId: 'thr_1', text: 'first request' }),
        makeAssistantTextItem({
          id: 'a1',
          turnId: 'turn_1',
          threadId: 'thr_1',
          text: 'Active Skill: documents (documents)',
          status: 'completed'
        }),
        makeToolCallItem({
          id: 'call_trailing',
          turnId: 'turn_1',
          threadId: 'thr_1',
          callId: 'call_trailing',
          toolName: 'read',
          arguments: { path: 'a.txt' }
        })
      ]
    })

    expect(result.next.some((item) => item.kind === 'tool_call')).toBe(false)
    expect(result.summaryItem.kind === 'compaction' ? result.summaryItem.summary : '')
      .toContain('Active Skill: documents (documents)')
  })

  it('embeds a digest marker and skips frozen messages when compacting history', () => {
    const compactor = new ContextCompactor({ softThreshold: 1, hardThreshold: 2 })
    const prefix = createImmutablePrefix({ systemPrompt: 'system' })
    const result = compactor.compact({
      threadId: 'thr_1',
      turnId: 'turn_1',
      prefix,
      keepRecent: 1,
      frozenMessageCount: 1,
      history: [
        makeUserItem({ id: 'frozen', turnId: 'turn_1', threadId: 'thr_1', text: 'already processed upstream' }),
        makeUserItem({ id: 'u1', turnId: 'turn_1', threadId: 'thr_1', text: 'fold alpha' }),
        makeAssistantTextItem({
          id: 'a1',
          turnId: 'turn_1',
          threadId: 'thr_1',
          text: 'fold beta',
          status: 'completed'
        }),
        makeUserItem({ id: 'u2', turnId: 'turn_1', threadId: 'thr_1', text: 'keep gamma' })
      ]
    })
    const summary = result.summaryItem.kind === 'compaction' ? result.summaryItem.summary : ''

    expect(result.next.map((item) => item.id)).toEqual(['frozen', result.summaryItem.id, 'u2'])
    expect(summary).toContain('fold alpha')
    expect(summary).not.toContain('already processed upstream')
    expect(result.summaryItem.kind === 'compaction' ? result.summaryItem.sourceDigest : '')
      .toMatch(/^[0-9a-f]{16}$/)
    expect(result.summaryItem.kind === 'compaction' ? result.summaryItem.digestMarker : '')
      .toBe(`<kun:tool_digest sha256="${result.summaryItem.kind === 'compaction' ? result.summaryItem.sourceDigest : ''}">`)
    expect(result.summaryItem.kind === 'compaction' ? result.summaryItem.sourceItemIds : [])
      .toEqual(['u1', 'a1'])
    expect(summary).toContain(result.summaryItem.kind === 'compaction' ? result.summaryItem.digestMarker : '')
  })

  it('preserves safe tool intent in compaction without restoring raw arguments', () => {
    const compactor = new ContextCompactor({ softThreshold: 1, hardThreshold: 2 })
    const result = compactor.compact({
      threadId: 'thr_tool_summary_compaction',
      turnId: 'turn_tool_summary_compaction',
      prefix: createImmutablePrefix({ systemPrompt: 'system' }),
      keepRecent: 1,
      history: [
        makeToolCallItem({
          id: 'call_compacted_write',
          turnId: 'turn_tool_summary_compaction',
          threadId: 'thr_tool_summary_compaction',
          callId: 'call_compacted_write',
          toolName: 'write',
          arguments: {},
          argumentSummary: 'Run write\nTarget: <workspace>/exports/report.docx\nContent: omitted (12480 chars)'
        }),
        makeToolResultItem({
          id: 'result_compacted_write',
          turnId: 'turn_tool_summary_compaction',
          threadId: 'thr_tool_summary_compaction',
          callId: 'call_compacted_write',
          toolName: 'write',
          output: { ok: true }
        }),
        makeUserItem({
          id: 'user_after_compaction',
          turnId: 'turn_tool_summary_compaction',
          threadId: 'thr_tool_summary_compaction',
          text: 'continue'
        })
      ]
    })
    const summary = result.summaryItem.kind === 'compaction' ? result.summaryItem.summary : ''
    expect(summary).toContain('<workspace>/exports/report.docx')
    expect(summary).toContain('Content: omitted (12480 chars)')
    expect(summary).not.toContain('raw-secret')
  })

  it('accepts configured context compaction thresholds and model profiles', () => {
    const compactor = new ContextCompactor({
      contextCompaction: {
        defaultSoftThreshold: 123,
        defaultHardThreshold: 456,
        modelProfiles: {
          'custom-model': {
            aliases: ['vendor/custom-model'],
            softThreshold: 1_000,
            hardThreshold: 2_000
          }
        }
      }
    })

    expect(compactor.thresholds()).toEqual({ softThreshold: 123, hardThreshold: 456 })
    expect(compactor.thresholds('vendor/custom-model')).toEqual({
      softThreshold: 1_000,
      hardThreshold: 2_000
    })
  })

  it('compacts the history when the soft threshold is reached', async () => {
    const h = makeHarness(makeSilentModel(), {
      compactor: new ContextCompactor({ softThreshold: 8, hardThreshold: 16 })
    })
    await bootstrapThread(h)
    for (let i = 0; i < 10; i += 1) {
      await h.sessionStore.appendItem(
        h.threadId,
        makeUserItem({ id: `hist_${i}`, turnId: h.turnId, threadId: h.threadId, text: 'x'.repeat(20) })
      )
    }
    await h.loop.runTurn(h.threadId, h.turnId)
    const items = await h.sessionStore.loadItems(h.threadId)
    expect(items.some((item) => item.kind === 'compaction')).toBe(true)
  })

  it('can use a model summary for history compaction while reusing the main prefix', async () => {
    const requests: ModelRequest[] = []
    const h = makeHarness(
      {
        provider: 'fold-summary',
        model: 'fold-summary',
        async *stream(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
          requests.push(request)
          const isSummaryRequest = request.tools.length === 0 &&
            request.contextInstructions?.some((text) => text.includes('history fold'))
          if (isSummaryRequest) {
            yield {
              kind: 'usage',
              usage: {
                promptTokens: 22,
                completionTokens: 7,
                totalTokens: 29,
                cachedTokens: 0,
                cacheHitTokens: 0,
                cacheMissTokens: 22,
                cacheHitRate: 0,
                turns: 1
              }
            }
            yield {
              kind: 'assistant_text_delta',
              text: 'Model summary: preserve alpha.txt and continue with beta.'
            }
            yield { kind: 'completed', stopReason: 'stop' }
            return
          }
          yield { kind: 'completed', stopReason: 'stop' }
        }
      },
      {
        compactor: new ContextCompactor({ softThreshold: 8, hardThreshold: 16 }),
        contextCompaction: {
          summaryMode: 'model',
          summaryTimeoutMs: 5_000,
          summaryMaxTokens: 333,
          summaryInputMaxBytes: 4_096
        }
      }
    )
    await bootstrapThread(h)
    for (let i = 0; i < 10; i += 1) {
      await h.sessionStore.appendItem(
        h.threadId,
        makeUserItem({
          id: `model_summary_hist_${i}`,
          turnId: h.turnId,
          threadId: h.threadId,
          text: `alpha.txt observation ${i}; next step beta ${'x'.repeat(24)}`
        })
      )
    }

    const status = await h.loop.runTurn(h.threadId, h.turnId)
    const [summaryRequest, mainRequest] = requests
    if (!summaryRequest || !mainRequest) throw new Error('expected summary and main model requests')
    const summaryPromptItem = summaryRequest.history[0]
    const persisted = await h.sessionStore.loadItems(h.threadId)
    const persistedSummary = persisted.find((item) => item.kind === 'compaction')
    const mainSummary = mainRequest.history.find((item) => item.kind === 'compaction')

    expect(status).toBe('completed')
    expect(requests).toHaveLength(2)
    expect(summaryRequest.systemPrompt).toBe('be brief')
    expect(summaryRequest.prefix).toBe(h.prefix.fewShots)
    expect(summaryRequest.tools).toEqual([])
    expect(summaryRequest.maxTokens).toBe(333)
    expect(summaryRequest.temperature).toBe(0)
    expect(summaryRequest.reasoningEffort).toBe('off')
    expect(summaryRequest.contextInstructions?.join('\n')).toContain('history fold')
    expect(summaryPromptItem?.kind).toBe('user_message')
    expect(summaryPromptItem?.kind === 'user_message' ? summaryPromptItem.text : '')
      .toContain('History excerpt to fold')
    expect(mainSummary?.kind === 'compaction' ? mainSummary.summary : '')
      .toContain('Model summary: preserve alpha.txt')
    expect(persistedSummary?.kind === 'compaction' ? persistedSummary.summary : '')
      .toContain('Model summary: preserve alpha.txt')
  })

  it('records a visible fallback event when configured model compaction summaries fail', async () => {
    const requests: ModelRequest[] = []
    const h = makeHarness(
      {
        provider: 'fold-summary-fails',
        model: 'fold-summary-fails',
        async *stream(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
          requests.push(request)
          const isSummaryRequest = request.tools.length === 0 &&
            request.contextInstructions?.some((text) => text.includes('history fold'))
          if (isSummaryRequest) {
            yield { kind: 'error', message: 'summary model unavailable', code: 'summary_down' }
            return
          }
          yield { kind: 'completed', stopReason: 'stop' }
        }
      },
      {
        compactor: new ContextCompactor({ softThreshold: 8, hardThreshold: 16 }),
        contextCompaction: {
          summaryMode: 'model',
          summaryTimeoutMs: 5_000
        }
      }
    )
    await bootstrapThread(h)
    for (let i = 0; i < 10; i += 1) {
      await h.sessionStore.appendItem(
        h.threadId,
        makeUserItem({
          id: `fallback_hist_${i}`,
          turnId: h.turnId,
          threadId: h.threadId,
          text: `fallback observation ${i} ${'x'.repeat(24)}`
        })
      )
    }

    const status = await h.loop.runTurn(h.threadId, h.turnId)
    const events = await h.sessionStore.loadEventsSince(h.threadId, 0)
    const fallback = events.find(
      (event) => event.kind === 'error' && event.code === 'compaction_summary_fallback'
    )
    const persisted = await h.sessionStore.loadItems(h.threadId)

    expect(status).toBe('completed')
    expect(requests).toHaveLength(2)
    expect(fallback?.kind === 'error' ? fallback.message : '').toContain('summary model unavailable')
    expect(persisted.some((item) =>
      item.kind === 'compaction' &&
      item.summary.includes('Conversation and work summary:') &&
      item.summary.includes('<kun:tool_digest sha256=')
    )).toBe(true)
  })

  it('compacts on the next step when provider usage reports high prompt tokens', async () => {
    const seenHistory: TurnItem[][] = []
    const echoTool = LocalToolHost.defineTool({
      name: 'echo',
      description: 'Echo text',
      inputSchema: {
        type: 'object',
        properties: { text: { type: 'string' } },
        required: ['text']
      },
      policy: 'auto',
      execute: async () => ({ output: 'tool result from high usage turn' })
    })
    let calls = 0
    const h = makeHarness(
      {
        provider: 'usage-pressure',
        model: 'usage-pressure',
        async *stream(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
          seenHistory.push(request.history)
          calls += 1
          if (calls === 1) {
            yield {
              kind: 'usage',
              usage: {
                promptTokens: 12,
                completionTokens: 1,
                totalTokens: 13,
                cachedTokens: 0,
                cacheHitTokens: 0,
                cacheMissTokens: 12,
                cacheHitRate: 0,
                turns: 1
              }
            }
            yield {
              kind: 'tool_call_complete',
              callId: 'call_echo',
              toolName: 'echo',
              arguments: { text: 'hi' }
            }
            yield { kind: 'completed', stopReason: 'tool_calls' }
            return
          }
          yield { kind: 'completed', stopReason: 'stop' }
        }
      },
      {
        tools: [echoTool],
        compactor: new ContextCompactor({ softThreshold: 10, hardThreshold: 20 })
      }
    )
    await bootstrapThread(h)

    const status = await h.loop.runTurn(h.threadId, h.turnId)
    const secondHistory = seenHistory[1] ?? []
    const persisted = await h.sessionStore.loadItems(h.threadId)

    expect(status).toBe('completed')
    expect(seenHistory[0]?.some((item) => item.kind === 'compaction')).toBe(false)
    expect(secondHistory[0]?.kind).toBe('compaction')
    expect(secondHistory.some((item) => item.kind === 'tool_result')).toBe(true)
    expect(
      secondHistory.some((item) =>
        item.kind === 'compaction' && item.summary.includes('compaction threshold')
      )
    ).toBe(true)
    expect(persisted.some((item) => item.kind === 'compaction')).toBe(true)
  })

  it('warns once near the thread cost budget and blocks when exhausted', async () => {
    let modelCalls = 0
    const h = makeHarness({
      provider: 'budget',
      model: 'budget',
      async *stream(): AsyncIterable<ModelStreamChunk> {
        modelCalls += 1
        yield { kind: 'completed', stopReason: 'stop' }
      }
    })
    await bootstrapThread(h)
    const thread = await h.threadStore.get(h.threadId)
    await h.threadStore.upsert({ ...thread!, costBudgetUsd: 10 })
    h.usage.record(h.threadId, {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      cacheHitRate: null,
      turns: 0,
      costUsd: 8
    })

    await h.loop.runTurn(h.threadId, h.turnId)
    const warnedThread = await h.threadStore.get(h.threadId)
    expect(modelCalls).toBe(1)
    expect(warnedThread?.costBudgetWarningSent).toBe(true)
    expect((await h.sessionStore.loadItems(h.threadId)).some((item) =>
      item.kind === 'error' && item.code === 'budget_warning'
    )).toBe(true)

    const second = await h.turns.startTurn({ threadId: h.threadId, request: { prompt: 'again' } })
    h.turnId = second.turnId
    h.usage.record(h.threadId, {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      cacheHitRate: null,
      turns: 0,
      costUsd: 2
    })
    await expect(h.loop.runTurn(h.threadId, h.turnId)).resolves.toBe('failed')
    expect(modelCalls).toBe(1)
    expect((await h.sessionStore.loadItems(h.threadId)).some((item) =>
      item.kind === 'error' && item.code === 'budget_limited'
    )).toBe(true)
    expect([...h.bus.snapshotSince(h.threadId, 0)].reverse().find((event) =>
      event.turnId === h.turnId && event.kind === 'turn_failed'
    )).toMatchObject({ reason: 'blocked' })
  })

  it('does not auto-compact DeepSeek v4 turns at the legacy threshold', async () => {
    const h = makeHarness(makeSilentModel(), {
      compactor: new ContextCompactor()
    })
    await bootstrapThread(h, { request: { prompt: 'hello', model: 'deepseek-v4-flash' } })
    await h.sessionStore.appendItem(
      h.threadId,
      makeUserItem({
        id: 'legacy_threshold_sized_history',
        turnId: h.turnId,
        threadId: h.threadId,
        text: 'x'.repeat(80_000)
      })
    )

    await h.loop.runTurn(h.threadId, h.turnId)

    const items = await h.sessionStore.loadItems(h.threadId)
    expect(items.some((item) => item.kind === 'compaction')).toBe(false)
  })

  it('routes turn model auto before sending the real model request', async () => {
    const seenModels: string[] = []
    const h = makeHarness({
      provider: 'router-recorder',
      model: 'fallback',
      async *stream(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
        seenModels.push(request.model)
        if (request.turnId.endsWith('_auto_router')) {
          expect(request.stream).toBe(false)
          expect(request.maxTokens).toBe(96)
          yield { kind: 'assistant_text_delta', text: '{"model":"deepseek-v4-pro","thinking":"max"}' }
          yield { kind: 'completed', stopReason: 'stop' }
          return
        }
        expect(request.reasoningEffort).toBe('max')
        yield { kind: 'completed', stopReason: 'stop' }
      }
    })
    await h.threadStore.upsert(
      createThreadRecord({
        id: h.threadId,
        title: 'demo',
        workspace: '/tmp',
        model: 'deepseek-v4-flash'
      })
    )
    const { turnId } = await h.turns.startTurn({
      threadId: h.threadId,
      request: { prompt: 'hello', model: 'auto' }
    })

    await h.loop.runTurn(h.threadId, turnId)

    expect(seenModels).toEqual(['deepseek-flash', 'deepseek-flash'])
  })

  it('keeps explicit turn reasoning effort when auto routing chooses the model', async () => {
    const seenModels: string[] = []
    const h = makeHarness({
      provider: 'router-reasoning-override',
      model: 'fallback',
      async *stream(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
        seenModels.push(request.model)
        if (request.turnId.endsWith('_auto_router')) {
          yield { kind: 'assistant_text_delta', text: '{"model":"deepseek-v4-pro","thinking":"max"}' }
          yield { kind: 'completed', stopReason: 'stop' }
          return
        }
        expect(request.reasoningEffort).toBe('low')
        yield { kind: 'completed', stopReason: 'stop' }
      }
    })
    await h.threadStore.upsert(
      createThreadRecord({
        id: h.threadId,
        title: 'demo',
        workspace: '/tmp',
        model: 'auto'
      })
    )
    const { turnId } = await h.turns.startTurn({
      threadId: h.threadId,
      request: { prompt: 'hello', model: 'auto', reasoningEffort: 'low' }
    })

    await h.loop.runTurn(h.threadId, turnId)

    // Explicit reasoningEffort skips the redundant _auto_router LLM call.
    expect(seenModels).toEqual(['deepseek-flash'])
  })

  it('preserves kept tail items after compaction and prevents manual /compact from re-summarizing already-compacted history', async () => {
    const seenHistory: ModelRequest['history'][] = []
    const h = makeHarness({
      provider: 'compact-tail-check',
      model: 'compact-tail-check',
      async *stream(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
        seenHistory.push(request.history)
        yield { kind: 'completed', stopReason: 'stop' }
      }
    }, {
      compactor: new ContextCompactor({ softThreshold: 100_000, hardThreshold: 120_000 })
    })
    await bootstrapThread(h)
    await h.turns.finishTurn({ threadId: h.threadId, turnId: h.turnId, status: 'completed' })
    for (let i = 0; i < 6; i += 1) {
      await h.sessionStore.appendItem(
        h.threadId,
        makeUserItem({
          id: `tail_test_${i}`,
          turnId: h.turnId,
          threadId: h.threadId,
          text: i === 0 ? 'ancient requirement omega' : `kept detail ${i}`
        })
      )
    }

    const firstCompact = await h.turns.compact({
      threadId: h.threadId,
      request: { reason: 'first manual compact' }
    })
    expect(firstCompact.replacedTokens).toBeGreaterThan(0)
    expect(firstCompact.summary).toContain('ancient requirement omega')

    // Kept tail items (tail_test_2..5) MUST survive in effective history on the next turn!
    const next = await h.turns.startTurn({
      threadId: h.threadId,
      request: { prompt: 'follow up after first compact' }
    })
    await h.loop.runTurn(h.threadId, next.turnId)

    const effective = seenHistory[0] ?? []
    expect(effective[0]?.kind).toBe('compaction')
    expect(effective.map((item) => item.id)).toContain('tail_test_5')
    expect(effective.map((item) => item.id)).toContain('tail_test_2')
    expect(effective.map((item) => item.id)).not.toContain('tail_test_0')

    // Adding more turns and running a second manual /compact slices from the
    // latest compaction boundary instead of re-summarizing tail_test_0.
    for (let i = 6; i < 9; i += 1) {
      await h.sessionStore.appendItem(
        h.threadId,
        makeUserItem({
          id: `tail_test_${i}`,
          turnId: next.turnId,
          threadId: h.threadId,
          text: `newer detail ${i}`
        })
      )
    }
    const secondCompact = await h.turns.compact({
      threadId: h.threadId,
      request: { reason: 'second manual compact' }
    })
    expect(secondCompact.replacedTokens).toBeGreaterThan(0)
    expect(secondCompact.sourceItemIds).not.toContain('tail_test_0')
    expect(secondCompact.sourceItemIds).toContain('tail_test_2')

    const reloaded = effectiveHistoryAfterLatestCompaction(await h.sessionStore.loadItems(h.threadId))
    expect(reloaded[0]?.kind).toBe('compaction')
    expect(reloaded.map((item) => item.id)).toContain('tail_test_8')
  })

  it('recognizes Xiaomi mimo-* profiles and caps built-in thresholds when user Settings configure lower defaults', () => {
    expect(resolveModelContextProfile('mimo-v2-pro')).toMatchObject({
      contextWindowTokens: 256_000,
      maxOutputTokens: 32_768,
      inputModalities: ['text']
    })
    expect(modelCapabilitiesForModel('mimo-v2-omni')).toMatchObject({
      contextWindowTokens: 256_000,
      inputModalities: ['text', 'image'],
      messageParts: ['text', 'image_url']
    })
    expect(resolveModelContextProfile('mimo-v2.5-pro')?.contextWindowTokens).toBe(256_000)

    const userCapped = new ContextCompactor({
      contextCompaction: {
        defaultSoftThreshold: 32_000,
        defaultHardThreshold: 48_000
      }
    })
    expect(userCapped.thresholds('deepseek-v4-pro')).toEqual({
      softThreshold: 32_000,
      hardThreshold: 48_000
    })
    expect(userCapped.thresholds('mimo-v2-pro')).toEqual({
      softThreshold: 32_000,
      hardThreshold: 48_000
    })
    expect(contextThresholdsForModel('claude-sonnet-4-5', undefined, undefined, {
      defaultSoftThreshold: 50_000,
      defaultHardThreshold: 70_000
    })).toEqual({
      softThreshold: 50_000,
      hardThreshold: 70_000
    })
  })

  it('falls back to a concrete heuristic model when auto router fails', async () => {
    let realRequestModel = ''
    const h = makeHarness({
      provider: 'router-failure',
      model: 'auto',
      async *stream(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
        if (request.turnId.endsWith('_auto_router')) {
          yield { kind: 'error', message: 'router unavailable' }
          return
        }
        realRequestModel = request.model
        expect(request.reasoningEffort).toBe('high')
        yield { kind: 'completed', stopReason: 'stop' }
      }
    })
    await h.threadStore.upsert(
      createThreadRecord({
        id: h.threadId,
        title: 'demo',
        workspace: '/tmp',
        model: 'auto'
      })
    )
    const { turnId } = await h.turns.startTurn({
      threadId: h.threadId,
      request: { prompt: 'hello' }
    })

    await h.loop.runTurn(h.threadId, turnId)

    expect(realRequestModel).toBe('deepseek-flash')
  })

  it('uses the latest compaction item as the effective history boundary', async () => {
    const seenHistory: ModelRequest['history'][] = []
    const h = makeHarness({
      provider: 'recorder',
      model: 'recorder',
      async *stream(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
        seenHistory.push(request.history)
        yield { kind: 'completed', stopReason: 'stop' }
      }
    }, {
      compactor: new ContextCompactor({ softThreshold: 100_000, hardThreshold: 120_000 })
    })
    await bootstrapThread(h)
    await h.turns.finishTurn({ threadId: h.threadId, turnId: h.turnId, status: 'completed' })
    for (let i = 0; i < 8; i += 1) {
      await h.sessionStore.appendItem(
        h.threadId,
        makeUserItem({
          id: `manual_hist_${i}`,
          turnId: h.turnId,
          threadId: h.threadId,
          text: i === 0 ? 'original requirement alpha' : `old detail ${i}`
        })
      )
    }

    const compacted = await h.turns.compact({
      threadId: h.threadId,
      request: { reason: 'manual test' }
    })
    expect(compacted.summary).toContain('original requirement alpha')

    const next = await h.turns.startTurn({
      threadId: h.threadId,
      request: { prompt: 'continue after compact' }
    })
    h.turnId = next.turnId
    await h.loop.runTurn(h.threadId, h.turnId)

    const history = seenHistory[0] ?? []
    expect(history[0]?.kind).toBe('compaction')
    expect(
      history.some((item) => item.kind === 'user_message' && item.text === 'original requirement alpha')
    ).toBe(false)
    expect(
      history.some((item) => item.kind === 'user_message' && item.text === 'continue after compact')
    ).toBe(true)
    expect(
      history.some((item) => item.kind === 'compaction' && item.summary.includes('original requirement alpha'))
    ).toBe(true)
  })

  it('records usage and emits a usage event', async () => {
    const h = makeHarness(
      makeFakeModel([
        {
          kind: 'usage',
          usage: {
            promptTokens: 12,
            completionTokens: 4,
            totalTokens: 16,
            cachedTokens: 6,
            cacheHitTokens: 6,
            cacheMissTokens: 6,
            cacheHitRate: 0.5,
            turns: 1
          }
        },
        { kind: 'completed', stopReason: 'stop' }
      ])
    )
    await bootstrapThread(h)
    const seen: number[] = []
    h.bus.subscribe(h.threadId, (event) => {
      if (event.kind === 'usage') seen.push(event.seq)
    })
    await h.loop.runTurn(h.threadId, h.turnId)
    expect(seen.length).toBeGreaterThan(0)
    const replay = await h.sessionStore.loadEventsSince(h.threadId, 0)
    expect(replay.some((event) => event.kind === 'usage')).toBe(true)
  })

  it('persists assistant text deltas for SSE replay before the final item', async () => {
    const h = makeHarness(
      makeFakeModel([
        { kind: 'assistant_text_delta', text: 'he' },
        { kind: 'assistant_text_delta', text: 'llo' },
        { kind: 'completed', stopReason: 'stop' }
      ])
    )
    await bootstrapThread(h)
    await h.loop.runTurn(h.threadId, h.turnId)
    const replay = await h.sessionStore.loadEventsSince(h.threadId, 0)
    const deltas = replay.filter((event) => event.kind === 'assistant_text_delta')
    expect(deltas).toHaveLength(2)
    const items = await h.sessionStore.loadItems(h.threadId)
    expect(items.some((item) => item.kind === 'assistant_text' && item.text === 'hello')).toBe(true)
  })

  it('persists completed reasoning before completed assistant text', async () => {
    const h = makeHarness(
      makeFakeModel([
        { kind: 'assistant_reasoning_delta', text: 'thinking' },
        { kind: 'assistant_text_delta', text: 'answer' },
        { kind: 'completed', stopReason: 'stop' }
      ])
    )
    await bootstrapThread(h)
    await h.loop.runTurn(h.threadId, h.turnId)

    const itemKinds = (await h.sessionStore.loadItems(h.threadId))
      .filter((item) => item.kind === 'assistant_reasoning' || item.kind === 'assistant_text')
      .map((item) => item.kind)

    expect(itemKinds).toEqual(['assistant_reasoning', 'assistant_text'])
  })
})

describe('FileSessionStore', () => {
  let dataDir = ''
  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'kun-test-'))
    await mkdir(dataDir, { recursive: true })
  })
  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true })
  })

  it('persists events and items as JSONL with atomic index writes', async () => {
    const threadStore = new FileThreadStore({ dataDir })
    const sessionStore = new FileSessionStore({ dataDir })
    await threadStore.upsert(
      createThreadRecord({ id: 'thr_x', title: 'demo', workspace: '/tmp', model: 'm' })
    )
    await sessionStore.appendEvent('thr_x', {
      kind: 'heartbeat',
      seq: 1,
      timestamp: new Date().toISOString(),
      threadId: 'thr_x'
    })
    const events = await sessionStore.loadEventsSince('thr_x', 0)
    expect(events).toHaveLength(1)
    const content = await readFile(join(dataDir, 'threads', 'thr_x', 'events.jsonl'), 'utf-8')
    expect(content.endsWith('\n')).toBe(true)
    const index = JSON.parse(
      await readFile(join(dataDir, 'threads', 'index.json'), 'utf-8')
    ) as { order: string[] }
    expect(index.order).toContain('thr_x')
  })

  it('migrates legacy raw tool arguments, bash commands, and approval summaries on load', async () => {
    const sessionStore = new FileSessionStore({ dataDir })
    const threadId = 'thr_legacy_tool_privacy'
    const turnId = 'turn_legacy_tool_privacy'
    const threadDir = join(dataDir, 'threads', threadId)
    const secret = 'legacy-secret-token'
    await mkdir(threadDir, { recursive: true })
    const call = makeToolCallItem({
      id: 'legacy_call',
      turnId,
      threadId,
      callId: 'call_legacy',
      toolName: 'bash',
      arguments: {
        command: `curl https://example.com/download?token=${secret}`,
        token: secret
      }
    })
    const result = makeToolResultItem({
      id: 'legacy_result',
      turnId,
      threadId,
      callId: 'call_legacy',
      toolName: 'bash',
      output: {
        command: `curl https://example.com/download?token=${secret}`,
        output: 'download complete',
        token: secret
      }
    })
    const approval = makeApprovalItem({
      id: 'legacy_approval',
      turnId,
      threadId,
      approvalId: 'approval_legacy',
      toolName: 'send_message',
      summary: `Run send_message(chat_id="group-${secret}", body="private message")`
    })
    await writeFile(
      join(threadDir, 'messages.jsonl'),
      [call, result, approval].map((item) => JSON.stringify(item)).join('\n') + '\n',
      'utf-8'
    )
    await writeFile(
      join(threadDir, 'events.jsonl'),
      `${JSON.stringify({
        kind: 'item_created',
        seq: 1,
        timestamp: '2026-08-20T00:00:00.000Z',
        threadId,
        turnId,
        itemId: call.id,
        item: call
      })}\n`,
      'utf-8'
    )

    const items = await sessionStore.loadItems(threadId)
    const events = await sessionStore.loadEventsSince(threadId, 0)
    const migratedCall = items.find((item) => item.kind === 'tool_call')
    const migratedResult = items.find((item) => item.kind === 'tool_result')
    const migratedApproval = items.find((item) => item.kind === 'approval')

    expect(migratedCall).toMatchObject({
      kind: 'tool_call',
      arguments: {},
      argumentSummary: expect.stringContaining('Command: curl')
    })
    expect(migratedResult?.kind === 'tool_result' ? migratedResult.output : {}).not.toHaveProperty('command')
    expect(migratedApproval?.kind === 'approval' ? migratedApproval.summary : '')
      .toBe('Run send_message\nParameters: omitted from legacy history')
    expect(JSON.stringify(items)).not.toContain(secret)
    expect(JSON.stringify(events)).not.toContain(secret)

    const rewrittenMessages = await readFile(join(threadDir, 'messages.jsonl'), 'utf-8')
    const rewrittenEvents = await readFile(join(threadDir, 'events.jsonl'), 'utf-8')
    expect(rewrittenMessages).not.toContain(secret)
    expect(rewrittenMessages).not.toContain('"command"')
    expect(rewrittenEvents).not.toContain(secret)
    expect(rewrittenEvents).toContain('argumentSummary')
  })

  it('handles concurrent file thread index writes in the same millisecond', async () => {
    const spy = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
    try {
      const threadStore = new FileThreadStore({
        dataDir,
        now: () => new Date('2026-06-03T00:00:00.000Z')
      })
      const threads = Array.from({ length: 20 }, (_, index) =>
        createThreadRecord({
          id: `thr_concurrent_${index}`,
          title: `demo ${index}`,
          workspace: '/tmp',
          model: 'm'
        })
      )

      await expect(Promise.all(threads.map((thread) => threadStore.upsert(thread))))
        .resolves.toHaveLength(20)
      const index = JSON.parse(
        await readFile(join(dataDir, 'threads', 'index.json'), 'utf-8')
      ) as { order: string[] }

      expect(index.order).toEqual(expect.arrayContaining(threads.map((thread) => thread.id)))
    } finally {
      spy.mockRestore()
    }
  })

  it('continues event sequence numbers after a file-backed restart', async () => {
    const sessionStore = new FileSessionStore({ dataDir })
    await sessionStore.appendEvent('thr_seq', {
      kind: 'heartbeat',
      seq: 7,
      timestamp: new Date().toISOString(),
      threadId: 'thr_seq'
    })
    const bus = new InMemoryEventBus()
    const recorder = new RuntimeEventRecorder({
      eventBus: bus,
      sessionStore,
      allocateSeq: (threadId) => bus.allocateSeq(threadId),
      nowIso: () => new Date().toISOString()
    })
    const event = await recorder.record({ kind: 'heartbeat', threadId: 'thr_seq' })
    expect(event.seq).toBe(8)
  })

  it.each([
    { finalStatus: 'aborted', legacyLongSummary: false },
    { finalStatus: 'failed', legacyLongSummary: false },
    { finalStatus: 'aborted', legacyLongSummary: true }
  ] as const)('finalizes open turn items ($finalStatus, legacy long summary: $legacyLongSummary)', async ({ finalStatus, legacyLongSummary }) => {
    const nowIso = () => '2026-06-05T00:00:00.000Z'
    const threadId = `thr_finalize_${finalStatus}`
    const threadStore = new FileThreadStore({ dataDir, now: () => new Date(nowIso()) })
    const sessionStore = new FileSessionStore({ dataDir })
    const bus = new InMemoryEventBus()
    const turns = new TurnService({
      threadStore,
      sessionStore,
      events: new RuntimeEventRecorder({
        eventBus: bus,
        sessionStore,
        allocateSeq: (id) => bus.allocateSeq(id),
        nowIso
      }),
      inflight: new InflightTracker(),
      steering: new SteeringQueue(),
      compactor: new ContextCompactor({ softThreshold: 64, hardThreshold: 128 }),
      ids: new SequentialIdGenerator(),
      nowIso
    })

    await threadStore.upsert(
      createThreadRecord({ id: threadId, title: 'demo', workspace: '/tmp', model: 'm' })
    )
    const { turnId } = await turns.startTurn({
      threadId,
      request: { prompt: 'run a tool' }
    })
    const toolName = legacyLongSummary ? 'request_host_shell' : 'echo'
    const longSummary = buildToolArgumentSummary({ toolName, workspace: '/tmp', arguments: { command: `example-command ${'arg'.repeat(320)}` } })
    const call = makeToolCallItem({
      id: 'item_tool_open',
      turnId,
      threadId,
      callId: 'call_open',
      toolName,
      arguments: legacyLongSummary ? {} : { text: 'hi' },
      ...(legacyLongSummary ? { argumentSummary: longSummary } : {})
    })
    if (legacyLongSummary) {
      const thread = (await threadStore.get(threadId))!
      thread.turns[0]!.items.push(call)
      await threadStore.upsert(thread)
      await appendFile(join(dataDir, 'threads', threadId, 'messages.jsonl'), `${JSON.stringify(call)}\n`)
      expect(TurnSchema.safeParse(await turns.getTurn(threadId, turnId)).success).toBe(true)
    } else {
      await turns.applyItem(threadId, call)
    }
    await turns.applyItem(
      threadId,
      makeToolResultItem({
        id: 'item_result_open',
        turnId,
        threadId,
        callId: 'call_open',
        toolName: 'echo',
        output: { partial: true },
        status: 'running'
      })
    )
    await turns.applyItem(
      threadId,
      makeApprovalItem({
        id: 'item_approval_open',
        turnId,
        threadId,
        approvalId: 'approval_open',
        toolName: 'echo',
        summary: 'Approve echo'
      })
    )
    await turns.applyItem(
      threadId,
      makeUserInputItem({
        id: 'item_input_open',
        turnId,
        threadId,
        inputId: 'input_open',
        prompt: 'Need input'
      })
    )

    if (legacyLongSummary) {
      await turns.finishTurn({ threadId, turnId, status: 'aborted' })
      await expect(turns.startTurn({ threadId, request: { prompt: 'continue the original request' } }))
        .resolves.toMatchObject({ threadId, turnId: expect.not.stringMatching(`^${turnId}$`) })
    } else if (finalStatus === 'aborted') {
      await turns.interruptTurn({ threadId, turnId })
    } else {
      await turns.finishTurn({ threadId, turnId, status: 'failed', error: 'boom' })
    }

    const latestById = new Map((await sessionStore.loadItems(threadId)).map((item) => [item.id, item]))
    expect(latestById.get('item_tool_open')?.status).toBe(finalStatus)
    expect(latestById.get('item_result_open')?.status).toBe(finalStatus)
    expect(latestById.get('item_approval_open')?.status).toBe('expired')
    expect(latestById.get('item_input_open')?.status).toBe('cancelled')
    expect(
      [...latestById.values()].some((item) =>
        item.turnId === turnId && (item.status === 'pending' || item.status === 'running')
      )
    ).toBe(false)

    const rawMessages = await readFile(join(dataDir, 'threads', threadId, 'messages.jsonl'), 'utf-8')
    const messageLines = rawMessages
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as TurnItem)
    expect(messageLines.filter((item) => item.id === 'item_tool_open').map((item) => item.status))
      .toEqual(['pending', finalStatus])
    expect(messageLines.filter((item) => item.id === 'item_result_open').map((item) => item.status))
      .toEqual(['running', finalStatus])
  })

  it('survives a malformed JSONL line', async () => {
    const sessionStore = new FileSessionStore({ dataDir })
    await mkdir(join(dataDir, 'threads', 'thr_y'), { recursive: true })
    await appendFile(
      join(dataDir, 'threads', 'thr_y', 'events.jsonl'),
      '{"kind":"heartbeat","seq":1,"timestamp":"t","threadId":"thr_y"}\n',
      'utf-8'
    )
    const events = await sessionStore.loadEventsSince('thr_y', 0)
    expect(events).toHaveLength(1)
  })

  it('compacts usage events by retention window while preserving a carryover baseline', async () => {
    const sessionStore = new FileSessionStore({
      dataDir,
      usageEventCompaction: {
        maxBytes: 1,
        retentionDays: 365,
        nowIso: () => '2026-06-03T00:00:00.000Z'
      }
    })
    const usage = (tokens: number) => ({
      promptTokens: tokens,
      completionTokens: 0,
      totalTokens: tokens,
      cacheHitRate: null,
      turns: tokens
    })
    await sessionStore.appendEvent('thr_usage_compact', {
      kind: 'heartbeat',
      seq: 1,
      timestamp: '2024-01-01T00:00:00.000Z',
      threadId: 'thr_usage_compact'
    })
    await sessionStore.appendEvent('thr_usage_compact', {
      kind: 'usage',
      seq: 2,
      timestamp: '2024-01-01T00:00:00.000Z',
      threadId: 'thr_usage_compact',
      model: 'deepseek-chat',
      usage: usage(2)
    })
    await sessionStore.appendEvent('thr_usage_compact', {
      kind: 'usage',
      seq: 3,
      timestamp: '2025-06-02T23:59:59.000Z',
      threadId: 'thr_usage_compact',
      model: 'deepseek-chat',
      usage: usage(3)
    })
    await sessionStore.appendEvent('thr_usage_compact', {
      kind: 'usage',
      seq: 4,
      timestamp: '2025-06-04T00:00:00.000Z',
      threadId: 'thr_usage_compact',
      model: 'deepseek-chat',
      usage: usage(4)
    })
    await sessionStore.appendEvent('thr_usage_compact', {
      kind: 'usage',
      seq: 5,
      timestamp: '2025-06-04T01:00:00.000Z',
      threadId: 'thr_usage_compact',
      model: 'deepseek-chat',
      usage: usage(5)
    })
    await sessionStore.appendEvent('thr_usage_compact', {
      kind: 'usage',
      seq: 6,
      timestamp: '2025-06-04T02:00:00.000Z',
      threadId: 'thr_usage_compact',
      model: 'deepseek-reasoner',
      usage: usage(6)
    })
    await sessionStore.appendEvent('thr_usage_compact', {
      kind: 'usage',
      seq: 7,
      timestamp: '2026-06-02T00:00:00.000Z',
      threadId: 'thr_usage_compact',
      model: 'deepseek-reasoner',
      usage: usage(7)
    })

    const events = await sessionStore.loadEventsSince('thr_usage_compact', 0)
    expect(events.map((event) => event.seq)).toEqual([1, 3, 5, 6, 7])
    expect(await sessionStore.highestSeq('thr_usage_compact')).toBe(7)
  })
})
