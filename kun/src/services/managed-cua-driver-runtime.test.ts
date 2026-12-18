import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CuaDriverCapabilityConfig, type CuaActivitySnapshot } from '../contracts/cua-driver.js'
import { ManagedCuaDriverRuntime } from './managed-cua-driver-runtime.js'

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('ManagedCuaDriverRuntime', () => {
  it('always emits idle snapshot on stopThread() and cleans up driver sessions', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kun-cua-rt-'))
    tempDirs.push(dir)
    const activities: CuaActivitySnapshot[] = []
    const driverCalls: Array<{ name: string; arguments: Record<string, unknown> }> = []
    const closeSpy = vi.fn(async () => undefined)

    const runtime = new ManagedCuaDriverRuntime({
      config: CuaDriverCapabilityConfig.parse({
        enabled: true,
        state: 'ready',
        executablePath: '/usr/local/bin/cua-driver',
        executionMode: 'act',
        deliveryPreference: 'foreground'
      }),
      configPath: join(dir, 'config.json'),
      dataDir: dir,
      apply: () => undefined,
      onActivity: (snap) => { activities.push(snap) },
      clientFactory: async () => ({
        callTool: async (input) => {
          driverCalls.push(input)
          return { content: [{ type: 'text', text: 'ok' }] }
        },
        close: closeSpy
      })
    })

    // Trigger a desktop capture so the client connects & emits observing activity
    const getDesktop = runtime.provider().tools.find((t) => t.name === 'cua_get_desktop_state')!
    await getDesktop.execute({}, {
      threadId: 'thr_rt_1',
      turnId: 'turn_rt_1',
      workspace: dir,
      approvalPolicy: 'auto',
      sandboxMode: 'workspace-write',
      abortSignal: new AbortController().signal,
      awaitApproval: async () => 'allow'
    })
    expect(runtime.activity()?.phase).toBe('observing')

    // Turn completion calls stopThread -> clears latestActivity, emits idle, disables virtual cursor, ends session
    await runtime.stopThread('thr_rt_1')
    expect(runtime.activity()).toBeNull()
    expect(activities[activities.length - 1]).toMatchObject({
      threadId: 'thr_rt_1',
      phase: 'idle'
    })
    expect(driverCalls.some((c) => c.name === 'set_agent_cursor_enabled' && c.arguments.enabled === false)).toBe(true)
    expect(driverCalls.some((c) => c.name === 'end_session' && c.arguments.session === 'cua_thr_rt_1')).toBe(true)

    // Calling stopThread even when already idle STILL broadcasts idle so renderer/HUD never miss teardown
    const beforeCount = activities.length
    await runtime.stopThread('thr_rt_2')
    expect(activities.length).toBe(beforeCount + 1)
    expect(activities[activities.length - 1]).toMatchObject({ threadId: 'thr_rt_2', phase: 'idle' })

    await runtime.close()
    expect(closeSpy).toHaveBeenCalledTimes(1)
  })

  it('revives tombstoned session across consecutive turns in the same thread, heals idle session_ended, and respawns dead driver transports', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kun-cua-rt-multiturn-'))
    tempDirs.push(dir)
    const endedSessions = new Set<string>()
    const driverCalls: Array<{ spawnId: number; name: string; arguments: Record<string, unknown> }> = []
    let spawnCount = 0
    let failNextCallWithTransportError = false
    const closeSpies: Array<ReturnType<typeof vi.fn>> = []

    const runtime = new ManagedCuaDriverRuntime({
      config: CuaDriverCapabilityConfig.parse({
        enabled: true,
        state: 'ready',
        executablePath: 'C:\\tools\\cua-driver.exe',
        executionMode: 'act',
        deliveryPreference: 'foreground'
      }),
      configPath: join(dir, 'config.json'),
      dataDir: dir,
      apply: () => undefined,
      clientFactory: async () => {
        const mySpawnId = ++spawnCount
        endedSessions.clear()
        const closeSpy = vi.fn(async () => undefined)
        closeSpies.push(closeSpy)
        return {
          callTool: async (input) => {
            driverCalls.push({ spawnId: mySpawnId, name: input.name, arguments: input.arguments })
            if (input.name === 'start_session') {
              const sid = String(input.arguments.session ?? '')
              endedSessions.delete(sid)
              return { content: [{ type: 'text', text: `started ${sid}` }] }
            }
            if (input.name === 'end_session') {
              const sid = String(input.arguments.session ?? '')
              endedSessions.add(sid)
              return { content: [{ type: 'text', text: `ended ${sid}` }] }
            }
            if (failNextCallWithTransportError) {
              failNextCallWithTransportError = false
              throw new Error('MCP error -32001: Request timed out')
            }
            const sid = typeof input.arguments.session === 'string' ? input.arguments.session : ''
            if (sid && endedSessions.has(sid)) {
              return {
                isError: true,
                structuredContent: { status: 'refused', refusal: { code: 'session_ended' } },
                content: [{ type: 'text', text: `session "${sid}" has ended` }]
              }
            }
            return {
              structuredContent: { screenshot_width: 1280, screenshot_height: 720, screenshot_original_width: 1920, screenshot_original_height: 1080 },
              content: [{ type: 'text', text: `desktop ok (spawn ${mySpawnId})` }]
            }
          },
          close: closeSpy
        }
      }
    })

    const getDesktop = runtime.provider().tools.find((t) => t.name === 'cua_get_desktop_state')!
    const makeCtx = (turnId: string) => ({
      threadId: 'thr_same',
      turnId,
      workspace: dir,
      approvalPolicy: 'auto' as const,
      sandboxMode: 'workspace-write' as const,
      abortSignal: new AbortController().signal,
      awaitApproval: async () => 'allow' as const
    })

    // 1. Turn 1 succeeds, then stopThread() calls end_session("RailWise AI") tombstoning it
    const t1 = await getDesktop.execute({}, makeCtx('turn_1'))
    expect(t1.isError).toBe(false)
    await runtime.stopThread('thr_same')
    expect(endedSessions.has('RailWise AI')).toBe(true)

    // 2. Turn 2 in the SAME conversation MUST automatically revive "RailWise AI" via start_session and succeed!
    const t2 = await getDesktop.execute({}, makeCtx('turn_2'))
    expect(t2.isError).toBe(false)
    expect(endedSessions.has('RailWise AI')).toBe(false)
    expect(driverCalls.some((c) => c.name === 'start_session' && c.arguments.session === 'RailWise AI')).toBe(true)

    // 3. Even if cua-driver idle-TTL evicts "RailWise AI" unexpectedly without stopThread(),
    //    the resilient wrapper transparently revives and retries once with zero error!
    endedSessions.add('RailWise AI')
    const t3 = await getDesktop.execute({}, makeCtx('turn_3'))
    expect(t3.isError).toBe(false)
    expect(endedSessions.has('RailWise AI')).toBe(false)

    // 4. If cua-driver.exe hangs/disconnects mid-session, the runtime recycles the dead process,
    //    spawns a fresh cua-driver subprocess, and retries get_desktop_state transparently!
    failNextCallWithTransportError = true
    const t4 = await getDesktop.execute({}, makeCtx('turn_4'))
    expect(t4.isError).toBe(false)
    expect(spawnCount).toBe(2)
    expect(closeSpies[0]).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(t4.output)).toContain('spawn 2')

    await runtime.close()
    expect(closeSpies[1]).toHaveBeenCalledTimes(1)
  })
})
