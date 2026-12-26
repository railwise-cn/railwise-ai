import http from 'node:http'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CuaDriverCapabilityConfig, isCuaRelevantTurn, isExplicitCuaRequest } from '../contracts/cua-driver.js'
import { isBrowserTask } from '../contracts/browser-skill.js'
import { requiresWebSourceEvidence } from '../contracts/task-source-intent.js'
import type { TaskCommandResult } from '../contracts/execution.js'
import { parseServeOptions } from '../cli/serve.js'
import { createKunServeRuntime } from './runtime-factory.js'

const USER_2048_CUA_PROMPT =
  '你会玩 2048 游戏吗？用 cua 给我打开一个网页版的 2048 游戏页面，然后帮我玩一把，一步一步带着我来操作。你来操作，我来看'

type CapturedRequest = {
  model: string
  toolNames: string[]
  messagesText: string
}

type MockResponder = (reqIndex: number, parsed: Record<string, unknown>) => {
  content?: string
  toolCalls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }>
}

function expectStartedTurn(result: TaskCommandResult): { threadId: string; turnId: string } {
  if ((result.kind === 'chat_started' || result.kind === 'task_started') && result.turn?.turnId) {
    return { threadId: result.turn.threadId, turnId: result.turn.turnId }
  }
  throw new Error(`Expected started turn, got: ${JSON.stringify(result)}`)
}

async function startMockOpenAiServer(responder: MockResponder): Promise<{
  baseUrl: string
  captured: CapturedRequest[]
  close: () => Promise<void>
}> {
  const captured: CapturedRequest[] = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => { raw += String(chunk) })
    req.on('end', () => {
      const parsed = JSON.parse(raw) as Record<string, unknown>
      const tools = Array.isArray(parsed.tools) ? parsed.tools as Array<Record<string, unknown>> : []
      const toolNames = tools
        .map((t) => {
          const fn = t.function as Record<string, unknown> | undefined
          return typeof fn?.name === 'string' ? fn.name : typeof t.name === 'string' ? t.name : ''
        })
        .filter(Boolean)
      const messages = Array.isArray(parsed.messages) ? parsed.messages : []
      captured.push({
        model: String(parsed.model ?? ''),
        toolNames,
        messagesText: JSON.stringify(messages)
      })
      const reply = responder(captured.length - 1, parsed)
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const writeChunk = (delta: Record<string, unknown>, finishReason: string | null) => {
        res.write(`data: ${JSON.stringify({
          id: `chatcmpl-${captured.length}`,
          object: 'chat.completion.chunk',
          created: 1,
          model: parsed.model,
          choices: [{ index: 0, delta, finish_reason: finishReason }]
        })}\n\n`)
      }
      if (reply.toolCalls?.length) {
        writeChunk({
          role: 'assistant',
          tool_calls: reply.toolCalls.map((call, idx) => ({
            index: idx,
            id: call.id,
            type: 'function',
            function: { name: call.name, arguments: JSON.stringify(call.arguments) }
          }))
        }, null)
        writeChunk({}, 'tool_calls')
      } else {
        writeChunk({ role: 'assistant', content: reply.content ?? '好的。' }, null)
        writeChunk({}, 'stop')
      }
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as { port: number }
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    captured,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

async function waitForTurnSettlement(
  runtime: Awaited<ReturnType<typeof createKunServeRuntime>>,
  threadId: string,
  turnId: string,
  timeoutMs = 15_000
): Promise<{ status: string; error?: string }> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const thread = await runtime.threadService.get(threadId)
    const turn = thread?.turns.find((t) => t.id === turnId)
    if (turn && !['running', 'queued'].includes(turn.status)) {
      return { status: turn.status, ...(turn.error ? { error: turn.error } : {}) }
    }
    await new Promise((r) => setTimeout(r, 40))
  }
  throw new Error(`Timed out waiting for turn ${turnId} to settle`)
}

describe('full-stack CUA routing, tool advertisement, and anti-retry-loop guards', () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.().catch(() => undefined)
    }
  })

  it('routes explicit CUA web interaction prompts cleanly without BrowserSkill hijack or web-evidence gate', () => {
    expect(isExplicitCuaRequest(USER_2048_CUA_PROMPT)).toBe(true)
    expect(isBrowserTask(USER_2048_CUA_PROMPT)).toBe(false)
    expect(requiresWebSourceEvidence(USER_2048_CUA_PROMPT)).toBe(false)

    // Negation and explanatory questions must not falsely trigger CUA intent
    expect(isExplicitCuaRequest('不要用 cua，请使用 BrowserSkill 打开 https://example.com')).toBe(false)
    expect(isBrowserTask('不要用 cua，请使用 BrowserSkill 打开 https://example.com')).toBe(true)
    expect(isExplicitCuaRequest('什么是 CUA 电脑操控功能？')).toBe(false)
  })

  it('advertises all cua_* tools and never triggers BrowserSkill preflight on both auto and new intents (even with Ego installed)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kun-cua-fullstack-'))
    const mock = await startMockOpenAiServer(() => ({
      content: '已准备通过电脑操控打开网页版 2048 并逐步操作。'
    }))
    cleanups.push(async () => {
      await mock.close()
      rmSync(dir, { recursive: true, force: true })
    })

    writeFileSync(join(dir, 'config.json'), JSON.stringify({
      capabilities: {
        cuaDriver: CuaDriverCapabilityConfig.parse({
          enabled: true,
          userDisabled: false,
          source: 'managed',
          executablePath: process.execPath,
          executableHash: 'a'.repeat(64),
          version: '0.76.1',
          executionMode: 'act',
          deliveryPreference: 'foreground',
          state: 'ready',
          revision: 1
        }),
        browserSkill: { enabled: false, state: 'not_installed' },
        egoBrowser: {
          state: 'installed',
          executablePath: process.execPath,
          executableHash: 'b'.repeat(64),
          revision: 1
        },
        web: { enabled: true, fetchEnabled: true, searchEnabled: true }
      }
    }, null, 2))

    const opts = parseServeOptions([
      '--data-dir', dir, '--insecure',
      '--model', 'deepseek-v4-flash',
      '--sandbox-mode', 'workspace-write',
      '--approval-policy', 'auto'
    ])
    const runtime = await createKunServeRuntime({
      ...opts,
      baseUrl: mock.baseUrl,
      apiKey: 'test-key',
      endpointFormat: 'chat_completions',
      insecure: true,
      runtimeToken: ''
    })
    cleanups.push(async () => { await runtime.shutdown?.() })

    const thread = await runtime.threadService.create({
      workspace: dir,
      model: 'deepseek-v4-flash',
      mode: 'agent',
      approvalPolicy: 'auto',
      sandboxMode: 'workspace-write'
    })

    // 1. Test intent='auto' (what FloatingComposer/chat-store sends)
    const autoRes = await runtime.taskCoordinator!.command({
      threadId: thread.id,
      intent: 'auto',
      idempotencyKey: 'auto-2048',
      request: { prompt: USER_2048_CUA_PROMPT, displayText: USER_2048_CUA_PROMPT, mode: 'agent' }
    })
    expect(autoRes.kind).not.toBe('capability_required')
    const autoTurnRef = expectStartedTurn(autoRes)
    const autoSettled = await waitForTurnSettlement(runtime, autoTurnRef.threadId, autoTurnRef.turnId)
    expect(autoSettled.status).toBe('completed')
    expect(mock.captured).toHaveLength(1)

    const call1 = mock.captured[0]!
    expect(call1.toolNames).toContain('cua_get_desktop_state')
    expect(call1.toolNames).toContain('cua_launch_app')
    expect(call1.toolNames).toContain('cua_click')
    expect(call1.toolNames).toContain('cua_press_key')
    expect(call1.toolNames).toContain('cua_draw_path')
    expect(call1.messagesText).toContain('[Authoritative CUA Status — Current Turn]')

    const afterAuto = await runtime.threadService.get(autoTurnRef.threadId)
    const autoTurn = afterAuto?.turns.find((t) => t.id === autoTurnRef.turnId)
    expect(autoTurn?.executionGrant?.allowedProviderIds).toContain('cua-driver')
    expect(autoTurn?.executionGrant?.networkAllowlist).toContain('*')

    // 2. Test intent='new' (must NOT be hijacked by disabled BrowserSkill preflight!)
    const newRes = await runtime.taskCoordinator!.command({
      threadId: thread.id,
      intent: 'new',
      idempotencyKey: 'new-2048',
      request: { prompt: USER_2048_CUA_PROMPT, displayText: USER_2048_CUA_PROMPT, mode: 'agent' }
    })
    expect(newRes.kind).toBe('task_started')
    const newTurnRef = expectStartedTurn(newRes)
    const newSettled = await waitForTurnSettlement(runtime, newTurnRef.threadId, newTurnRef.turnId)
    expect(newSettled.status).toBe('completed')
    expect(mock.captured).toHaveLength(2)
    expect(mock.captured[1]!.toolNames).toContain('cua_get_desktop_state')
  })

  it('prevents an inherited writing skill allowed-tools list from stripping cua_* tools on a follow-up CUA turn', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kun-cua-skill-isolation-'))
    const skillRoot = join(dir, 'skills')
    const writerSkillDir = join(skillRoot, 'writing-agent')
    mkdirSync(writerSkillDir, { recursive: true })
    writeFileSync(join(writerSkillDir, 'skill.json'), JSON.stringify({
      id: 'writing-agent',
      name: 'writing-agent',
      description: '中文长文与公众号文章润色写作工作流 Skill。',
      version: '1.0.0',
      entry: 'SKILL.md',
      triggers: { commands: [], promptPatterns: ['润色'], fileTypes: [] },
      allowedTools: ['read', 'write', 'edit']
    }, null, 2))
    writeFileSync(join(writerSkillDir, 'SKILL.md'), '# writing-agent\n写作专用技能。\n')

    let turnCounter = 0
    const mock = await startMockOpenAiServer(() => {
      turnCounter += 1
      if (turnCounter === 1) {
        return { content: '当前会话不支持 CUA，我只有读取和写入文件的工具，已保留本地演示草稿。' }
      }
      return { content: '已确认 CUA 工具可用，马上开始操作。' }
    })
    cleanups.push(async () => {
      await mock.close()
      rmSync(dir, { recursive: true, force: true })
    })

    writeFileSync(join(dir, 'config.json'), JSON.stringify({
      capabilities: {
        skills: { enabled: true, roots: [skillRoot], legacySkillMd: true },
        cuaDriver: CuaDriverCapabilityConfig.parse({
          enabled: true,
          userDisabled: false,
          source: 'managed',
          executablePath: process.execPath,
          executableHash: 'c'.repeat(64),
          version: '0.76.1',
          executionMode: 'act',
          deliveryPreference: 'foreground',
          state: 'ready',
          revision: 1
        })
      }
    }, null, 2))

    const opts = parseServeOptions([
      '--data-dir', dir, '--insecure',
      '--model', 'deepseek-v4-flash',
      '--sandbox-mode', 'workspace-write',
      '--approval-policy', 'auto'
    ])
    const runtime = await createKunServeRuntime({
      ...opts,
      baseUrl: mock.baseUrl,
      apiKey: 'test-key',
      endpointFormat: 'chat_completions',
      insecure: true,
      runtimeToken: ''
    })
    cleanups.push(async () => { await runtime.shutdown?.() })

    const thread = await runtime.threadService.create({
      workspace: dir,
      model: 'deepseek-v4-flash',
      mode: 'agent',
      approvalPolicy: 'auto',
      sandboxMode: 'workspace-write'
    })

    // Turn 1: explicitly activates narrow writing-agent skill (allowed-tools: read/write/edit)
    // and poisons conversation history with an old "当前会话不支持 CUA" assistant message.
    const t1 = await runtime.taskCoordinator!.command({
      threadId: thread.id,
      intent: 'auto',
      idempotencyKey: 'turn-1-writer',
      request: { prompt: '/skill:writing-agent 帮我润色一段 2048 玩法说明', mode: 'agent' }
    })
    const t1Ref = expectStartedTurn(t1)
    await waitForTurnSettlement(runtime, t1Ref.threadId, t1Ref.turnId)
    expect(mock.captured[0]!.toolNames).not.toContain('cua_get_desktop_state')

    // Turn 2: explicit CUA request in the SAME thread MUST regain all cua_* tools
    // AND inject the post-history authoritative CUA status instruction!
    const t2 = await runtime.taskCoordinator!.command({
      threadId: thread.id,
      intent: 'auto',
      idempotencyKey: 'turn-2-cua',
      request: { prompt: USER_2048_CUA_PROMPT, displayText: USER_2048_CUA_PROMPT, mode: 'agent' }
    })
    const t2Ref = expectStartedTurn(t2)
    const settled2 = await waitForTurnSettlement(runtime, t2Ref.threadId, t2Ref.turnId)
    expect(settled2.status).toBe('completed')

    const call2 = mock.captured.at(-1)!
    expect(call2.toolNames).toContain('cua_get_desktop_state')
    expect(call2.toolNames).toContain('cua_launch_app')
    expect(call2.toolNames).toContain('cua_press_key')
    const poisonedIdx = call2.messagesText.indexOf('当前会话不支持 CUA')
    const authIdx = call2.messagesText.indexOf('[Authoritative CUA Status — Current Turn]')
    expect(poisonedIdx).toBeGreaterThan(-1)
    expect(authIdx).toBeGreaterThan(poisonedIdx)
  })

  it('stops cleanly in 1 reply instead of a 7x repeated-reply stall loop when CUA is reported disabled/unavailable', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kun-cua-no-retry-spam-'))
    const mock = await startMockOpenAiServer(() => ({
      content: '这轮我无法用 CUA 打开网页操作 2048：桌面操控工具没有被启用，我只有读取和写入文件的工具，无法打开浏览器，也发不出真实的点击或方向键。等桌面操控恢复后，回复“继续”即可。'
    }))
    cleanups.push(async () => {
      await mock.close()
      rmSync(dir, { recursive: true, force: true })
    })

    writeFileSync(join(dir, 'config.json'), JSON.stringify({
      capabilities: {
        cuaDriver: CuaDriverCapabilityConfig.parse({ enabled: false, state: 'disabled' }),
        web: { enabled: true, fetchEnabled: true, searchEnabled: true }
      }
    }, null, 2))

    const opts = parseServeOptions([
      '--data-dir', dir, '--insecure',
      '--model', 'deepseek-v4-flash',
      '--sandbox-mode', 'workspace-write',
      '--approval-policy', 'auto'
    ])
    const runtime = await createKunServeRuntime({
      ...opts,
      baseUrl: mock.baseUrl,
      apiKey: 'test-key',
      endpointFormat: 'chat_completions',
      insecure: true,
      runtimeToken: ''
    })
    cleanups.push(async () => { await runtime.shutdown?.() })

    const thread = await runtime.threadService.create({
      workspace: dir,
      model: 'deepseek-v4-flash',
      mode: 'agent',
      approvalPolicy: 'auto',
      sandboxMode: 'workspace-write'
    })

    // Even when a URL is present (triggering requiresWebEvidence=true), a CUA-blocked reply
    // must transition cleanly to waiting_user in 1 attempt — NEVER 7 repeated paragraphs + turn_failed!
    const urlPrompt = '用 cua 打开 https://play2048.co/ 帮我玩一把 2048'
    const res = await runtime.taskCoordinator!.command({
      threadId: thread.id,
      intent: 'auto',
      idempotencyKey: 'cua-disabled-url',
      request: { prompt: urlPrompt, displayText: urlPrompt, mode: 'agent' }
    })
    const turnRef = expectStartedTurn(res)
    const settled = await waitForTurnSettlement(runtime, turnRef.threadId, turnRef.turnId)
    expect(settled.status).toBe('completed')
    expect(mock.captured).toHaveLength(1)
  })

  it('keeps explicit CUA browser-search prompts in the main thread and clears any stale BrowserSkill waiting card', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kun-cua-clear-bsk-'))
    const mock = await startMockOpenAiServer(() => ({ content: '已通过 CUA 打开浏览器完成搜索。' }))
    cleanups.push(async () => {
      await mock.close()
      rmSync(dir, { recursive: true, force: true })
    })

    writeFileSync(join(dir, 'config.json'), JSON.stringify({
      capabilities: {
        cuaDriver: CuaDriverCapabilityConfig.parse({
          enabled: true,
          state: 'ready',
          executablePath: '/usr/local/bin/cua-driver',
          executionMode: 'act',
          deliveryPreference: 'foreground'
        }),
        browserSkill: { enabled: true, state: 'needs_extension', revision: 1, origins: [], interaction: 'interact', browsers: [] },
        web: { enabled: true, fetchEnabled: true, searchEnabled: true }
      }
    }, null, 2))

    const opts = parseServeOptions([
      '--data-dir', dir, '--insecure',
      '--model', 'deepseek-v4-flash',
      '--sandbox-mode', 'workspace-write',
      '--approval-policy', 'auto'
    ])
    const runtime = await createKunServeRuntime({
      ...opts,
      baseUrl: mock.baseUrl,
      apiKey: 'test-key',
      endpointFormat: 'chat_completions',
      insecure: true,
      runtimeToken: ''
    })
    cleanups.push(async () => { await runtime.shutdown?.() })

    const thread = await runtime.threadService.create({
      workspace: dir,
      model: 'deepseek-v4-flash',
      mode: 'agent',
      approvalPolicy: 'auto',
      sandboxMode: 'workspace-write'
    })

    // 1. Prompt without "cua" -> blocked waiting on BrowserSkill
    const nonCuaPrompt = '不错，你再打开浏览器去帮我搜索一下，宁波现在有运营的轨道交通有多少公里，形成 Excel 表格'
    const first = await runtime.taskCoordinator!.command({
      threadId: thread.id,
      intent: 'auto',
      idempotencyKey: 'turn-non-cua',
      request: { prompt: nonCuaPrompt, displayText: nonCuaPrompt, mode: 'agent' }
    })
    expect(first.kind).toBe('capability_required')

    // 2. Follow-up switching explicitly to "使用 cua打开浏览器" -> MUST run in main thread (not side thread),
    //    cancel the stale waiting BrowserSkill task, and advertise cua_* tools without BrowserSkill hijack!
    const cuaPrompt = '不错，你再使用 cua打开浏览器去帮我搜索一下，宁波现在有运营的轨道交通有多少公里，把这个数量给我统计出来，形成 Excel 表格'
    const second = await runtime.taskCoordinator!.command({
      threadId: thread.id,
      intent: 'auto',
      idempotencyKey: 'turn-switch-cua',
      request: { prompt: cuaPrompt, displayText: cuaPrompt, mode: 'agent' }
    })
    const turnRef = expectStartedTurn(second)
    expect(turnRef.threadId).toBe(thread.id)
    await waitForTurnSettlement(runtime, turnRef.threadId, turnRef.turnId)
    expect(mock.captured[0]!.toolNames).toContain('cua_launch_app')
    expect(mock.captured[0]!.toolNames).toContain('cua_get_desktop_state')
    expect(first.kind === 'capability_required' && first.task ? runtime.taskRepository?.get(first.task.id)?.status : undefined).toBe('cancelled')
  })

  it('never advertises cua_* tools or cua_setup_status on unrelated writing/poster/coding turns even when CUA is ready', async () => {
    expect(isCuaRelevantTurn({ prompt: '请将照片分别制作成一张独立的高级设计海报，每张照片单独输出' })).toBe(false)
    expect(isCuaRelevantTurn({ prompt: '帮我给这个测绘报价文档配一张图' })).toBe(false)
    expect(isCuaRelevantTurn({ prompt: '帮我审查这段 TypeScript 代码有没有内存泄漏' })).toBe(false)
    expect(isCuaRelevantTurn({ prompt: '不要用 cua，帮我写一份周报' })).toBe(false)
    expect(isCuaRelevantTurn({ prompt: '打开画图帮我画一只小猫' })).toBe(true)
    expect(isCuaRelevantTurn({ prompt: USER_2048_CUA_PROMPT })).toBe(true)
    expect(isCuaRelevantTurn({ prompt: '继续点下一步', threadHasRecentCuaActivity: true })).toBe(true)

    const dir = mkdtempSync(join(tmpdir(), 'kun-cua-unrelated-'))
    const mock = await startMockOpenAiServer(() => ({ content: '已为您规划海报设计方案。' }))
    cleanups.push(async () => {
      await mock.close()
      rmSync(dir, { recursive: true, force: true })
    })

    writeFileSync(join(dir, 'config.json'), JSON.stringify({
      capabilities: {
        cuaDriver: CuaDriverCapabilityConfig.parse({
          enabled: true,
          userDisabled: false,
          source: 'managed',
          executablePath: process.execPath,
          executableHash: 'd'.repeat(64),
          version: '0.83.0',
          executionMode: 'act',
          deliveryPreference: 'foreground',
          state: 'ready',
          revision: 1
        })
      }
    }, null, 2))

    const opts = parseServeOptions([
      '--data-dir', dir, '--insecure',
      '--model', 'deepseek-v4-flash',
      '--sandbox-mode', 'workspace-write',
      '--approval-policy', 'auto'
    ])
    const runtime = await createKunServeRuntime({
      ...opts,
      baseUrl: mock.baseUrl,
      apiKey: 'test-key',
      endpointFormat: 'chat_completions',
      insecure: true,
      runtimeToken: ''
    })
    cleanups.push(async () => { await runtime.shutdown?.() })

    const thread = await runtime.threadService.create({
      workspace: dir,
      model: 'deepseek-v4-flash',
      mode: 'agent',
      approvalPolicy: 'auto',
      sandboxMode: 'workspace-write'
    })

    const res = await runtime.taskCoordinator!.command({
      threadId: thread.id,
      intent: 'auto',
      idempotencyKey: 'unrelated-poster-turn',
      request: { prompt: '请将照片分别制作成一张独立的高级设计海报，每张照片单独输出', mode: 'agent' }
    })
    const turnRef = expectStartedTurn(res)
    const settled = await waitForTurnSettlement(runtime, turnRef.threadId, turnRef.turnId)
    expect(settled.status).toBe('completed')
    expect(mock.captured).toHaveLength(1)
    const advertised = mock.captured[0]!.toolNames
    expect(advertised.filter((name) => name.startsWith('cua_'))).toEqual([])
  })
})
