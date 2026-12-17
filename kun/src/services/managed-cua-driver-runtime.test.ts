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
})
