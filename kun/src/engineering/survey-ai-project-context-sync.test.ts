import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { InMemoryThreadStore } from '../adapters/in-memory-thread-store.js'
import { InMemoryEventBus } from '../adapters/in-memory-event-bus.js'
import { InMemorySessionStore } from '../adapters/in-memory-session-store.js'
import { RuntimeEventRecorder } from '../services/runtime-event-recorder.js'
import { ThreadService } from '../services/thread-service.js'
import { createThread } from '../server/routes/threads.js'
import { EngineeringService } from './engineering-service.js'
import { SurveyService } from './survey-service.js'
import { EngineeringContextService } from './engineering-context-service.js'
import { EngineeringAiOrchestrator } from './engineering-ai-orchestrator.js'
import { EngineeringAiRepository } from './engineering-ai-repository.js'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('Survey AI project-context synchronization & multi-thread backend guarantees', () => {
  it('supports forceNew engineering project threads while preserving history and syncing default titles on project rename', async () => {
    const threadStore = new InMemoryThreadStore()
    const eventBus = new InMemoryEventBus()
    const sessionStore = new InMemorySessionStore()
    let eventSeq = 0
    const events = new RuntimeEventRecorder({
      eventBus,
      sessionStore,
      allocateSeq: () => ++eventSeq,
      nowIso: () => new Date().toISOString()
    })
    let seq = 0
    const service = new ThreadService({
      threadStore,
      sessionStore,
      events,
      ids: { next: (prefix) => `${prefix}_${++seq}` },
      nowIso: () => new Date().toISOString()
    })

    const postThread = (body: Record<string, unknown>) =>
      createThread(
        service,
        new Request('http://127.0.0.1/v1/threads', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body)
        })
      )

    const basePayload = {
      workspace: '/tmp/hsr-ws',
      title: 'Survey AI · 新建内业任务',
      model: 'deepseek-reasoner',
      mode: 'agent',
      domain: 'engineering',
      projectId: 'proj_y7'
    }

    const parseBody = async <T,>(resp: Awaited<ReturnType<typeof createThread>>): Promise<T> =>
      'body' in resp && typeof resp.body === 'string'
        ? (JSON.parse(resp.body) as T)
        : ((await (resp as Response).json()) as T)

    const r1 = await postThread(basePayload)
    expect(r1.status).toBe(201)
    const t1 = await parseBody<{ id: string; title: string }>(r1)

    // Without forceNew, engineering ensure is idempotent and returns t1
    const r2 = await postThread(basePayload)
    expect(r2.status).toBe(200)
    const t2 = await parseBody<{ id: string }>(r2)
    expect(t2.id).toBe(t1.id)

    // With forceNew: true, creates a fresh clean conversation bound to the same project
    const r3 = await postThread({
      ...basePayload,
      title: 'Survey AI · y7',
      forceNew: true
    })
    expect(r3.status).toBe(201)
    const t3 = await parseBody<{ id: string; title: string }>(r3)
    expect(t3.id).not.toBe(t1.id)
    expect(t3.title).toBe('Survey AI · y7')

    const listed = await service.list({ domain: 'engineering', projectId: 'proj_y7', includeArchived: false })
    expect(listed.map((t) => t.id)).toEqual(expect.arrayContaining([t1.id, t3.id]))

    // Project rename syncs default placeholder titles without overwriting custom titles
    await service.update(t3.id, { title: '第三边粗差专项讨论' })
    await service.syncEngineeringProjectTitle('proj_y7', '/tmp/hsr-ws', '新建内业任务', 'y7')
    const afterT1 = await service.get(t1.id)
    const afterT3 = await service.get(t3.id)
    expect(afterT1?.title).toBe('Survey AI · y7')
    expect(afterT3?.title).toBe('第三边粗差专项讨论')
  })

  it('injects live project digest and isolates metro-protection monitoring skills on control-network projects', async () => {
    const dataRoot = makeTempDir('rw-survey-ai-ctx-')
    const ws = makeTempDir('rw-survey-ai-ws-')
    const engineering = new EngineeringService({ rootDir: dataRoot })
    const survey = new SurveyService({
      rootDir: dataRoot,
      getProject: (id) => engineering.getProject(id)
    })
    const context = new EngineeringContextService(engineering, undefined, survey)
    const repository = new EngineeringAiRepository({ rootDir: dataRoot })
    const threadStore = new InMemoryThreadStore()
    const eventBus = new InMemoryEventBus()
    const sessionStore = new InMemorySessionStore()
    let eventSeq = 0
    const events = new RuntimeEventRecorder({
      eventBus,
      sessionStore,
      allocateSeq: () => ++eventSeq,
      nowIso: () => new Date().toISOString()
    })
    let seq = 0
    const threads = new ThreadService({
      threadStore,
      sessionStore,
      events,
      ids: { next: (prefix) => `${prefix}_${++seq}` },
      nowIso: () => new Date().toISOString()
    })

    const orchestrator = new EngineeringAiOrchestrator({
      context,
      engineering,
      repository,
      threadStore,
      turns: {} as never,
      runTurn: () => undefined
    })

    try {
      const cpProj = engineering.createProject({
        name: 'y7_CPIII精测网',
        taskType: 'control-network',
        monitoringType: 'control-network',
        unit: 'm',
        signConvention: 'positive',
        workspace: ws,
        expectedRevision: 0,
        idempotencyKey: 'create-cp-proj-sync-test'
      })
      const cpThread = await threads.create({
        workspace: ws,
        title: 'Survey AI · y7_CPIII精测网',
        model: 'deepseek-reasoner',
        mode: 'agent',
        domain: 'engineering',
        projectId: cpProj.id
      })

      const cpPolicy = await orchestrator.conversationPolicy(cpThread.id, cpProj.id, 'turn_1')
      expect(cpPolicy.instruction).toContain('[Active Engineering Project Context: "y7_CPIII精测网"]')
      expect(cpPolicy.instruction).toContain('taskType=control-network')
      expect(cpPolicy.disallowedSkillIds).toEqual(['di-bao-monitoring', 'operational-monitoring'])

      const monProj = engineering.createProject({
        name: '地铁3号线区间保护区监测',
        taskType: 'deformation',
        monitoringType: 'settlement',
        unit: 'mm',
        signConvention: 'negative',
        thresholds: { warning: 10, alarm: 20 },
        workspace: ws,
        expectedRevision: 0,
        idempotencyKey: 'create-mon-proj-sync-test'
      })
      const monThread = await threads.create({
        workspace: ws,
        title: 'Survey AI · 地铁3号线区间保护区监测',
        model: 'deepseek-reasoner',
        mode: 'agent',
        domain: 'engineering',
        projectId: monProj.id
      })

      const monPolicy = await orchestrator.conversationPolicy(monThread.id, monProj.id, 'turn_2')
      expect(monPolicy.instruction).toContain('[Active Engineering Project Context: "地铁3号线区间保护区监测"]')
      expect(monPolicy.instruction).toContain('warning:10mm')
      expect(monPolicy.disallowedSkillIds ?? []).not.toContain('di-bao-monitoring')
      expect(monPolicy.disallowedSkillIds).toContain('rail-any-station-control-network')
    } finally {
      engineering.close()
      repository.close()
    }
  })
})
