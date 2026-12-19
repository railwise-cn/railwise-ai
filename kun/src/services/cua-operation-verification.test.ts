import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { InMemorySessionStore } from '../adapters/in-memory-session-store.js'
import { InMemoryThreadStore } from '../adapters/in-memory-thread-store.js'
import { createThreadRecord } from '../domain/thread.js'
import { CuaOperationVerificationService } from './cua-operation-verification.js'
import { TaskController } from './task-controller.js'
import { TaskRunRepository } from './task-run-repository.js'
import { presentTaskRun } from './task-user-presentation.js'

const cleanup: string[] = []

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('CuaOperationVerificationService', () => {
  it('verifies stalled outcome_unknown CUA tool receipts, clears unknown attention, and restores the Resume action', async () => {
    const root = await mkdtemp(join(tmpdir(), 'workwise-cua-verify-'))
    cleanup.push(root)
    const repository = new TaskRunRepository(join(root, 'tasks.sqlite3'))
    const threadStore = new InMemoryThreadStore()
    const sessionStore = new InMemorySessionStore()
    const thread = createThreadRecord({
      id: 'thread_cua_verify',
      title: 'CUA Paint Drawing',
      workspace: root,
      model: 'deepseek-flash'
    })
    await threadStore.upsert(thread)

    let now = '2026-12-18T01:30:00.000Z'
    const controller = new TaskController({
      repository,
      threadStore,
      sessionStore,
      nowIso: () => now,
      ownerId: 'test-runtime'
    })
    const task = controller.ensureTask({
      thread,
      turnId: 'turn_draw',
      request: { prompt: '使用cua帮我打开画板，帮我画一头大象' }
    })
    controller.beginAttempt(thread.id, 'turn_draw')
    const started = controller.beginToolOperation('turn_draw', {
      callId: 'call_draw_1',
      toolName: 'cua_draw_path',
      providerId: 'cua-driver',
      arguments: { relative: true, points: [{ x: 300, y: 400 }, { x: 500, y: 400 }] }
    })!
    controller.recordToolDispatch(started.token, started.key)
    controller.finishToolOperation(started.token, started.key, undefined)

    const stalled = controller.suspendUnknownToolOutcome(thread.id, 'turn_draw')
    expect(stalled?.kind).toBe('stalled')
    const stalledTask = repository.get(task.id)!
    expect(stalledTask.blockCode).toBe('outcome_unknown')
    expect(presentTaskRun(stalledTask).presentation?.actions).toEqual(['verify', 'open_thread'])
    expect(repository.attention(`unknown_${task.id}`)?.status).toBe('pending')

    const receipt = repository.operations(task.id, 'tool').find((op) => op.status === 'outcome_unknown')!
    expect(receipt).toBeTruthy()

    const verifier = new CuaOperationVerificationService({
      repository,
      controller,
      inspectDesktop: async () => ({ state: 'ready', windowsSampleBytes: 240 }),
      nowIso: () => now
    })
    expect(verifier.handles(task.id, receipt.id)).toBe(true)

    now = '2026-12-18T01:31:00.000Z'
    const res = await verifier.verify(task.id, receipt.id, {
      expectedRevision: stalledTask.revision,
      idempotencyKey: 'verify-key-1'
    })
    expect(res.status).toBe('verified')
    expect(res.evidence?.provider).toBe('cua-driver')
    expect(res.evidence?.operation).toBe('cua_draw_path')
    expect(res.evidence?.verified).toBe(true)

    const resumedTask = repository.get(task.id)!
    expect(resumedTask.status).toBe('paused')
    expect(resumedTask.blockCode).toBeUndefined()
    expect(presentTaskRun(resumedTask).presentation?.actions).toContain('resume')
    expect(repository.attention(`unknown_${task.id}`)?.status).toBe('answered')

    // Replaying the exact same idempotency key succeeds without revision errors
    const replay = await verifier.verify(task.id, receipt.id, {
      expectedRevision: stalledTask.revision,
      idempotencyKey: 'verify-key-1'
    })
    expect(replay.status).toBe('verified')
    expect(replay.evidence?.resultHash).toBe(res.evidence?.resultHash)
    repository.close()
  })
})
