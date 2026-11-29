import { mkdtemp, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { InMemoryThreadStore } from '../in-memory-thread-store.js'
import { InMemorySessionStore } from '../in-memory-session-store.js'
import { PersistentApprovalGate } from '../persistent-human-gates.js'
import { createThreadRecord } from '../../domain/thread.js'
import { makeAssistantTextItem } from '../../domain/item.js'
import { verifiedShellDeliverablePaths } from '../../loop/turn-completion-guard.js'
import { validateArtifactFile } from '../../services/artifact-validator.js'
import { TaskController } from '../../services/task-controller.js'
import { TaskRunRepository } from '../../services/task-run-repository.js'
import { ExecutionGrantSchema } from '../../contracts/permissions.js'
import type { ToolHostContext } from '../../ports/tool-host.js'
import { CapabilityRegistry } from './capability-registry.js'
import { LocalToolHost } from './local-tool-host.js'
import { createBashLocalTool, stopAllBashSessions } from './builtin-bash-tool.js'
import { shellRuntimeInfo } from './builtin-tool-utils.js'
import { buildScopedHostShellToolProviders } from './scoped-host-shell-tool-provider.js'
import { HostShellVerificationService } from '../../services/host-shell-verification.js'
import { getTaskOperationReceipts } from '../../server/routes/tasks.js'
import { buildRouter } from '../../server/routes/index.js'
import { sanitizeToolResultOutput } from '../../security/tool-persistence-security.js'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { await stopAllBashSessions('test_cleanup'); for (const close of cleanup.splice(0)) await close() })

async function fixture(prompt = '在工作区运行一次本地检查命令。') {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'railwise-scoped-shell-')))
  const repository = new TaskRunRepository(join(root, 'tasks.sqlite3'))
  cleanup.push(async () => { repository.close(); await rm(root, { recursive: true, force: true }) })
  const threadStore = new InMemoryThreadStore(), sessionStore = new InMemorySessionStore()
  const thread = createThreadRecord({ id: 'thread', title: 'scoped shell fixture', workspace: root, model: 'fixture' })
  await threadStore.upsert(thread)
  let now = '2026-11-10T00:00:00.000Z'
  const nowIso = () => now
  const tasks = new TaskController({ repository, threadStore, sessionStore, nowIso })
  const task = tasks.ensureTask({ thread, turnId: 'turn', request: { prompt } })
  tasks.beginAttempt(thread.id, 'turn')
  const gate = new PersistentApprovalGate(repository, nowIso), abort = new AbortController()
  const bashTool = createBashLocalTool({ sessionOutputRoot: join(root, 'shell-output'), sessionLifecycle: {
    onStarted(input) {
      const token = tasks.tokenForTurn('turn')!
      repository.createShellSession({ id: input.sessionId, taskId: task.id, nodeId: task.nodes[0]!.id, workspaceRoot: root, commandSummary: input.commandSummary,
        cwd: input.cwd, status: 'running', outputPath: input.outputPath, outputBytes: 0, createdAt: input.startedAt, startedAt: input.startedAt, revision: 0,
        pid: input.pid, processFingerprint: input.processFingerprint, processGroup: input.processGroup, ownerId: token.ownerId, executionId: token.executionId })
    },
    onFinished(input) {
      const session = repository.getShellSession(input.sessionId)
      if (session) repository.updateShellSession(input.sessionId, session.revision, current => ({ ...current, status: input.status, finishedAt: input.finishedAt, exitCode: input.exitCode, outputBytes: input.outputBytes }))
    }
  } })
  const execute = vi.spyOn(bashTool, 'execute'), onAuthorized = vi.fn(async () => {})
  const providers = buildScopedHostShellToolProviders({ repository, tasks, bashTool, nowIso, onAuthorized })
  const host = new LocalToolHost({ registry: new CapabilityRegistry([{ id: 'builtin', kind: 'built-in', enabled: true, available: true, tools: [bashTool] }, ...providers]) })
  const context: ToolHostContext = { threadId: 'thread', turnId: 'turn', workspace: root, approvalPolicy: 'auto', sandboxMode: 'workspace-write', abortSignal: abort.signal,
    assertExecution: () => tasks.assertToken(tasks.tokenForTurn('turn')!), awaitApproval: approval => gate.request(approval),
    executionGrant: ExecutionGrantSchema.parse({ id: 'grant', taskId: task.id, threadId: 'thread', turnId: 'turn', workspaceRoot: root,
      workspaceTrust: 'workspace-write', agentTrust: 'workspace-write', approvalPolicy: 'auto', sandboxMode: 'workspace-write',
      revision: 0, workspaceRevision: 0, agentRevision: 0, idempotencyKey: 'grant', issuedAt: nowIso() }) }
  const command = `"${process.execPath.replaceAll('"', '\\"')}" -e "process.stdout.write('approved-once')"`
  const args = { command, idempotency_key: 'one-command', ttl_seconds: 60, timeout_seconds: 10 }
  const invoke = (callId: string, raw = args, activeContext = context) =>
    host.execute({ callId, toolName: 'request_host_shell', arguments: raw }, activeContext)
  const run = async (callId: string, raw = args, decision: 'allow' | 'deny' = 'allow', activeContext = context) => {
    const pending = invoke(callId, raw, activeContext)
    await vi.waitFor(() => expect(gate.pending()).toHaveLength(1))
    gate.decide(gate.pending()[0]!.id, decision)
    return pending
  }
  return { root, repository, tasks, task, gate, abort, bashTool, execute, onAuthorized, providers, host, context, args, run, invoke, advance: (seconds: number) => { now = new Date(Date.parse(now) + seconds * 1000).toISOString() } }
}

describe('one-shot, explicitly reviewed host shell', () => {
  it('keeps ordinary Bash hidden and dispatches exactly one real command after persisted approval', async () => {
    const f = await fixture()
    expect((await f.host.listTools(f.context)).map(tool => tool.name)).toEqual(['request_host_shell', 'host_shell_session'])
    const pending = f.host.execute({ callId: 'one', toolName: 'request_host_shell', arguments: f.args }, f.context)
    await vi.waitFor(() => expect(f.gate.pending()).toHaveLength(1))
    expect(f.execute).not.toHaveBeenCalled()
    expect(f.gate.pending()[0]!.summary).toContain('Full host access for this exact command only')
    expect(f.gate.pending()[0]!.summary).toContain(`Workspace (JSON): ${JSON.stringify(f.root)}`)
    expect(f.gate.pending()[0]!.summary).toContain('Lifetime seconds: 60')
    f.gate.decide(f.gate.pending()[0]!.id, 'allow')
    const result = await pending
    expect(result).toMatchObject({ approved: true, item: { isError: false, output: { output: 'approved-once', status: 'completed', exit_code: 0 } } })
    expect(f.execute).toHaveBeenCalledOnce()
    expect(f.onAuthorized).toHaveBeenCalledOnce()
    expect(f.context.executionGrant).toMatchObject({ workspaceTrust: 'workspace-write', sandboxMode: 'workspace-write', revision: 0 })
    expect(f.repository.operations(f.task.id, 'host_shell')).toMatchObject([{ status: 'succeeded', request: { workspaceRoot: f.root }, result: { authorization: { executionGrantId: 'grant', leaseRevision: f.tasks.tokenForTurn('turn')!.leaseRevision } } }])
    const repeated = await f.invoke('repeat')
    expect(repeated.item).toMatchObject({ output: { output: 'approved-once' } })
    expect(f.execute).toHaveBeenCalledOnce()
    const conflicting = await f.invoke('conflict', { ...f.args, command: `${f.args.command} ` })
    expect(conflicting.item).toMatchObject({ isError: true, output: { code: 'idempotency_conflict' } })
    expect(f.execute).toHaveBeenCalledOnce()
    expect(f.repository.humanRequests('approval', false)).toHaveLength(1)
  })

  it('rejects denial, fake approval, changed arguments and revoked grants before any side effect', async () => {
    const f = await fixture(), tool = f.providers[0]!.tools[0]!
    await expect(tool.execute(f.args, { ...f.context, explicitApproval: { callId: 'fake', toolName: 'request_host_shell', requestHash: '0'.repeat(64) } })).rejects.toMatchObject({ code: 'host_shell_approval_required' })
    expect((await f.run('deny', f.args, 'deny')).approved).toBe(false)
    const changing = { ...f.args }
    const pending = f.host.execute({ callId: 'changed', toolName: 'request_host_shell', arguments: changing }, f.context)
    await vi.waitFor(() => expect(f.gate.pending()).toHaveLength(1))
    changing.command += ' '
    f.gate.decide(f.gate.pending()[0]!.id, 'allow')
    await expect(pending).resolves.toMatchObject({ item: { isError: true, output: { code: 'approval_request_changed' } } })
    const revokedContext = { ...f.context, validateExecutionGrant: vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined).mockRejectedValue(new Error('revoked')) }
    const revoked = await f.run('revoked', f.args, 'allow', revokedContext)
    expect(revoked.item).toMatchObject({ isError: true })
    expect(f.execute).not.toHaveBeenCalled()
    expect(f.repository.operations(f.task.id, 'host_shell')).toHaveLength(0)
  })

  it('blocks connector proxy commands and never advertises elevation for external tasks', async () => {
    const f = await fixture()
    for (const command of ['dws todo list', 'lark-cli task list', 'curl https://open.larksuite.com/api', 'curl https://oapi.dingtalk.com']) {
      const result = await f.invoke(`proxy-${command.length}`, { ...f.args, command })
      expect(result.item).toMatchObject({ isError: true, output: { code: 'host_shell_connector_proxy_blocked' } })
    }
    expect(f.execute).not.toHaveBeenCalled()
    expect(f.repository.humanRequests('approval', false)).toHaveLength(0)
    const external = await fixture('帮我处理钉钉待办。')
    expect((await external.host.listTools(external.context)).map(tool => tool.name)).not.toContain('request_host_shell')
    await expect(external.providers[0]!.tools[0]!.execute(external.args, external.context)).rejects.toMatchObject({ code: 'host_shell_scope_blocked' })
  })

  it('does not replay unknown results and rejects new scope after lease changes', async () => {
    const f = await fixture()
    f.execute.mockRejectedValue(new Error('lost after spawn'))
    const result = await f.run('unknown')
    expect(result.item).toMatchObject({ isError: true, output: { status: 'outcome_unknown' } })
    expect(f.repository.operations(f.task.id, 'host_shell')).toMatchObject([{ status: 'outcome_unknown' }])
    expect((await f.invoke('unknown-repeat')).item).toMatchObject({ isError: true, output: { status: 'outcome_unknown' } })
    expect(f.repository.humanRequests('approval', false)).toHaveLength(1)
    expect(f.execute).toHaveBeenCalledOnce()
    f.tasks.endRun('turn')
    const direct = f.providers[0]!.tools[0]!
    await expect(direct.execute({ ...f.args, idempotency_key: 'stale' }, f.context)).rejects.toMatchObject({ code: 'host_shell_scope_blocked' })
  })

  it('expires a persisted approval before dispatch instead of accepting a delayed replay', async () => {
    const f = await fixture()
    const context = { ...f.context, awaitApproval: async (approval: Parameters<typeof f.context.awaitApproval>[0]) => {
      const result = f.gate.request(approval)
      f.gate.decide(approval.id, 'allow')
      f.advance(6)
      return result
    } }
    const expired = await f.host.execute({ callId: 'expired', toolName: 'request_host_shell', arguments: { ...f.args, ttl_seconds: 5, timeout_seconds: 1 } }, context)
    expect(expired.item).toMatchObject({ isError: true, output: { code: 'host_shell_authorization_expired' } })
    expect(f.execute).not.toHaveBeenCalled()
    expect(f.repository.operations(f.task.id, 'host_shell')).toHaveLength(0)
  })

  it('returns a real bound session and allows poll/stop but never stdin writes or another task grant', async () => {
    const f = await fixture()
    const command = `"${process.execPath.replaceAll('"', '\\"')}" -e "process.stdout.write('started');setTimeout(()=>{},9000)"`
    const started = await f.run('session', { ...f.args, command })
    expect(started.item).toMatchObject({ output: { status: 'running', session_id: expect.any(String), authorizationId: expect.any(String) } })
    const output = (started.item as { output: Record<string, unknown> }).output
    const visible = sanitizeToolResultOutput('request_host_shell', output) as Record<string, unknown>
    expect(visible.authorizationId).toBe('<redacted>')
    const sessionArgs = { session_id: visible.session_id, action: 'poll', yield_seconds: 1 }
    const polled = await f.host.execute({ callId: 'poll', toolName: 'host_shell_session', arguments: sessionArgs }, f.context)
    expect(polled.item).toMatchObject({ output: { output: 'started', status: 'running', session_id: visible.session_id } })
    const denied = await f.host.execute({ callId: 'foreign-session', toolName: 'host_shell_session', arguments: { ...sessionArgs, session_id: 'bash_unrelated' } }, f.context)
    expect(denied.item).toMatchObject({ isError: true, output: { code: 'host_shell_scope_blocked' } })
    const ambiguous = await f.host.execute({ callId: 'ambiguous-session', toolName: 'host_shell_session', arguments: { ...sessionArgs, authorization_id: output.authorizationId } }, f.context)
    expect(ambiguous.item).toMatchObject({ isError: true })
    const laterGrant = { ...f.context, executionGrant: { ...f.context.executionGrant!, id: 'later-readback-grant' } }
    const laterPoll = await f.host.execute({ callId: 'later-poll', toolName: 'host_shell_session', arguments: { authorization_id: output.authorizationId, action: 'poll' } }, laterGrant)
    expect(laterPoll.item).toMatchObject({ output: { output: 'started', status: 'running' } })
    const laterStop = await f.host.execute({ callId: 'later-stop', toolName: 'host_shell_session', arguments: { ...sessionArgs, action: 'stop' } }, laterGrant)
    expect(laterStop.item).toMatchObject({ isError: true, output: { code: 'host_shell_scope_blocked' } })
    const write = await f.host.execute({ callId: 'write', toolName: 'host_shell_session', arguments: { ...sessionArgs, action: 'write', input: 'other command' } }, f.context)
    expect(write.item).toMatchObject({ isError: true })
    const changedGrant = await f.host.execute({ callId: 'changed-grant', toolName: 'host_shell_session', arguments: sessionArgs }, { ...f.context, executionGrant: { ...f.context.executionGrant!, agentRevision: 1 } })
    expect(changedGrant.item).toMatchObject({ isError: true, output: { code: 'host_shell_scope_blocked' } })
    const stopped = await f.host.execute({ callId: 'stop', toolName: 'host_shell_session', arguments: { ...sessionArgs, action: 'stop' } }, f.context)
    expect(stopped.item).toMatchObject({ output: { status: 'stopped', stop_sent: true } })
    expect(f.gate.pending()).toHaveLength(0)
  })
})

describe('read-only host command outcome verification', () => {
  it('registers a fresh MP4 from the exact reconciled command while refusing stale and out-of-scope claims', async () => {
    const f = await fixture('请制作视频并保存为 fresh.mp4。')
    const outside = await mkdtemp(join(tmpdir(), 'railwise-other-shell-'))
    cleanup.push(() => rm(outside, { recursive: true, force: true }))
    const video = await readFile(new URL('../../../../src/asset/img/web.mp4', import.meta.url))
    const stale = join(f.root, 'stale.mp4')
    const foreign = join(outside, 'foreign.mp4')
    const candidate = join(f.root, 'fresh.mp4')
    const recorder = join(f.root, 'video-fixture.cjs')
    await writeFile(stale, video)
    await utimes(stale, new Date(0), new Date(0))
    await writeFile(recorder, `const fs = require('node:fs');
      const timer = setInterval(() => {
        if (!fs.existsSync('record-video')) return;
        clearInterval(timer);
        fs.copyFileSync('stale.mp4', 'fresh.mp4');
        fs.copyFileSync('stale.mp4', ${JSON.stringify(foreign)});
      }, 10);
    `)
    const argumentsForCommand = [process.execPath, recorder]
    const powershell = ['pwsh', 'powershell'].includes(shellRuntimeInfo().name)
    const command = powershell
      ? `& ${argumentsForCommand.map(value => `'${value.replaceAll("'", "''")}'`).join(' ')}`
      : argumentsForCommand.map(value => `"${value.replaceAll('"', '\\"')}"`).join(' ')
    const running = await f.run('render', { ...f.args, command })
    const receipt = f.repository.operations(f.task.id, 'host_shell')[0]!
    expect(receipt.status).toBe('running')
    expect(running.item).toMatchObject({ output: { status: 'running' } })
    await writeFile(join(f.root, 'record-video'), '')
    const verification = new HostShellVerificationService(f.repository, join(f.root, 'shell-output'), () => new Date().toISOString())
    await vi.waitFor(async () => {
      await verification.reconcile(f.task.id)
      expect(f.repository.operation(f.task.id, receipt.idempotencyKey)?.status).toBe('succeeded')
    }, { timeout: 4000 })
    const { sessionId } = receipt.result as { sessionId: string }
    const session = f.repository.getShellSession(sessionId)!
    const recovered = await f.host.execute({ callId: 'poll-render', toolName: 'host_shell_session', arguments: {
      session_id: sessionId, action: 'poll'
    } }, f.context)
    const claim = makeAssistantTextItem({ id: 'result', turnId: 'turn', threadId: 'thread', status: 'completed',
      text: `已保存 \`fresh.mp4\`、\`stale.mp4\` 和 \`${relative(f.root, foreign)}\`。` })
    expect(verifiedShellDeliverablePaths([claim, recovered.item], 'turn')).toEqual([candidate])
    expect(verifiedShellDeliverablePaths([{ ...claim, turnId: 'next-turn' }, recovered.item], 'next-turn')).toEqual([])
    expect(recovered.item).toMatchObject({ output: { cwd: f.root, started_at: session.startedAt, finished_at: session.finishedAt, exit_code: 0 } })
    await expect(validateArtifactFile(candidate, 'mp4')).resolves.toMatchObject({ valid: true, format: 'mp4' })
    expect(f.execute).toHaveBeenCalledOnce()
  }, 10_000)

  it('recovers a lost response from the real session and settles both receipts without another command', async () => {
    const f = await fixture()
    await f.run('lost-response')
    const original = f.repository.operations(f.task.id, 'host_shell')[0]!
    const saved = original.result as { authorization: { requestHash: string; turnId: string }; sessionId: string }
    expect(saved.sessionId).toBe(f.repository.listShellSessions(f.task.id)[0]!.id)
    f.repository.finishOperation(f.task.id, original.idempotencyKey, { status: 'outcome_unknown', result: { authorization: saved.authorization, sessionId: saved.sessionId } })
    f.repository.beginOperation({ ownerId: f.task.id, idempotencyKey: 'outer-tool', kind: 'tool', request: { toolName: 'request_host_shell', callId: 'lost-response', turnId: saved.authorization.turnId, approvalRequestHash: saved.authorization.requestHash }, nowIso: new Date().toISOString() })
    f.repository.finishOperation(f.task.id, 'outer-tool', { status: 'outcome_unknown', result: { approved: true, item: { kind: 'tool_result', output: { code: 'outcome_unknown' }, isError: true } } })
    f.repository.beginOperation({ ownerId: f.task.id, idempotencyKey: 'denied-repeat', kind: 'tool', request: { toolName: 'request_host_shell', callId: 'another-call', turnId: saved.authorization.turnId, approvalRequestHash: saved.authorization.requestHash }, nowIso: new Date().toISOString() })
    f.repository.finishOperation(f.task.id, 'denied-repeat', { status: 'failed', result: { approved: false } })
    const service = new HostShellVerificationService(f.repository, join(f.root, 'shell-output'), () => new Date().toISOString())
    const router = buildRouter({ runtimeToken: 'synthetic', insecure: false, taskRepository: f.repository,
      verifyTaskOperationReceipt: service.verify.bind(service) } as never)
    const path = `/v1/tasks/${f.task.id}/receipts/${original.id}/verify`
    const route = router.match('POST', path)!
    const response = await route.handler(new Request(`http://runtime${path}`, { method: 'POST', headers: { authorization: 'Bearer synthetic', 'content-type': 'application/json' },
      body: JSON.stringify({ expectedRevision: f.repository.get(f.task.id)!.revision, idempotencyKey: 'readback' }) }), { params: route.params }) as { status: number; body: string }
    expect(response.status).toBe(200)
    const result = JSON.parse(response.body)
    expect(result).toMatchObject({ status: 'verified', shell: { status: 'verified', exitCode: 0 } })
    expect(result.shell.outputSha256).toMatch(/^[a-f0-9]{64}$/)
    expect(f.execute).toHaveBeenCalledOnce()
    expect(f.repository.operation(f.task.id, 'outer-tool')).toMatchObject({ status: 'succeeded', result: { originalOutcome: { status: 'outcome_unknown' } } })
    expect(f.repository.operation(f.task.id, 'denied-repeat')).toMatchObject({ status: 'failed', result: { approved: false } })
    expect(f.repository.unsettledOperations(f.task.id)).toEqual([])
    const projection = getTaskOperationReceipts({ taskRepository: f.repository } as never, f.task.id)
    expect(JSON.parse(projection.body)).toEqual(expect.arrayContaining([expect.objectContaining({ purpose: 'host_shell', status: 'succeeded', shell: expect.objectContaining({ exitCode: 0 }) })]))
    expect(JSON.stringify(projection.body)).not.toMatch(/approved-once|commandHash|authorization|executionGrant|workspaceRoot/)
    expect(f.repository.operations(f.task.id, 'effect_verification')).toEqual([])
  })

  it('reports a real nonzero exit as a command failure', async () => {
    const f = await fixture()
    const command = `"${process.execPath.replaceAll('"', '\\"')}" -e "process.exit(7)"`
    await f.run('failed-command', { ...f.args, command })
    const receipt = f.repository.operations(f.task.id, 'host_shell')[0]!
    const service = new HostShellVerificationService(f.repository, join(f.root, 'shell-output'), () => new Date().toISOString())
    const result = await service.verify(f.task.id, receipt.id, { expectedRevision: f.repository.get(f.task.id)!.revision, idempotencyKey: 'readback' })
    expect(result).toMatchObject({ status: 'failed', shell: { status: 'failed', exitCode: 7 }, errorCode: 'host_shell_failed_exit' })
    expect(f.repository.operation(f.task.id, receipt.idempotencyKey)?.status).toBe('failed')
    expect(f.execute).toHaveBeenCalledOnce()
  })

  it('keeps an unlinked historical command unknown with a specific reason', async () => {
    const f = await fixture()
    await f.run('historical')
    const receipt = f.repository.operations(f.task.id, 'host_shell')[0]!
    const saved = receipt.result as { authorization: unknown }
    f.repository.finishOperation(f.task.id, receipt.idempotencyKey, { status: 'outcome_unknown', result: { authorization: saved.authorization } })
    const service = new HostShellVerificationService(f.repository, join(f.root, 'shell-output'), () => new Date().toISOString())
    expect(await service.verify(f.task.id, receipt.id, { expectedRevision: f.repository.get(f.task.id)!.revision, idempotencyKey: 'readback' })).toMatchObject({ status: 'outcome_unknown', errorCode: 'host_shell_session_missing' })
    expect(f.repository.operation(f.task.id, receipt.idempotencyKey)?.status).toBe('outcome_unknown')
    expect(f.execute).toHaveBeenCalledOnce()
  })

  it('polls a known running command without dispatching another tool call', async () => {
    const f = await fixture()
    // Hold the real subprocess open until the first result has been observed.
    const marker = 'allow-fixture-exit'
    const script = "const fs=require('node:fs');const timer=setInterval(()=>{if(!fs.existsSync(process.argv[1]))return;clearInterval(timer);process.stdout.write('finished')},10)"
    const command = `"${process.execPath.replaceAll('"', '\\"')}" -e "${script}" ${marker}`
    await f.run('long-command', { ...f.args, command })
    expect(f.repository.operations(f.task.id, 'host_shell')[0]?.status).toBe('running')
    await writeFile(join(f.root, marker), '')
    const service = new HostShellVerificationService(f.repository, join(f.root, 'shell-output'), () => new Date().toISOString())
    await vi.waitFor(async () => {
      await service.reconcile(f.task.id)
      expect(f.repository.operations(f.task.id, 'host_shell')[0]).toMatchObject({ status: 'succeeded', result: { verification: { exitCode: 0 } } })
    }, { timeout: 4000 })
    expect(f.execute).toHaveBeenCalledOnce()
  })
})

it('keeps an exited or reused PID unknown when the original session has no exit evidence and never signals it', async () => {
  const f = await fixture()
  await f.run('pid-reuse')
  const receipt = f.repository.operations(f.task.id, 'host_shell')[0]!
  const saved = receipt.result as { authorization: unknown; sessionId: string }
  const session = f.repository.getShellSession(saved.sessionId)!
  f.repository.updateShellSession(session.id, session.revision, value => ({ ...value, status: 'interrupted', exitCode: undefined, pid: process.pid, processFingerprint: 'previous-process-fingerprint' }))
  f.repository.finishOperation(f.task.id, receipt.idempotencyKey, { status: 'outcome_unknown', result: { authorization: saved.authorization, sessionId: saved.sessionId } })
  const kill = vi.spyOn(process, 'kill')
  try {
    const service = new HostShellVerificationService(f.repository, join(f.root, 'shell-output'), () => new Date().toISOString())
    expect(await service.verify(f.task.id, receipt.id, { expectedRevision: f.repository.get(f.task.id)!.revision, idempotencyKey: 'readback' })).toMatchObject({ status: 'outcome_unknown', errorCode: 'host_shell_exit_unknown' })
    expect(kill).not.toHaveBeenCalled()
    expect(f.execute).toHaveBeenCalledOnce()
  } finally { kill.mockRestore() }
})

it('reconciles a signal-terminated session (exitCode undefined) to failed so budget-stopped tasks can retry', async () => {
  const f = await fixture()
  await f.run('terminated-on-budget')
  const receipt = f.repository.operations(f.task.id, 'host_shell')[0]!
  const saved = receipt.result as { authorization: unknown; sessionId: string }
  const session = f.repository.getShellSession(saved.sessionId)!
  f.repository.updateShellSession(session.id, session.revision, value => ({
    ...value,
    status: 'terminated',
    exitCode: undefined,
    finishedAt: '2026-11-29T01:23:01.491Z',
    pid: 999999,
    processFingerprint: 'darwin-utc:Sun Nov 29 01:22:56 2026'
  }))
  f.repository.finishOperation(f.task.id, receipt.idempotencyKey, {
    status: 'running',
    result: { ...saved, shell: { output: { session_id: saved.sessionId, status: 'running', partial: true } } }
  })
  const service = new HostShellVerificationService(f.repository, join(f.root, 'shell-output'), () => '2026-11-29T09:00:00.000Z')
  await service.reconcile(f.task.id)
  expect(f.repository.operation(f.task.id, receipt.idempotencyKey)).toMatchObject({
    status: 'failed',
    result: { verification: { status: 'failed', message: '原命令已在任务停止时终止。' } }
  })
})
