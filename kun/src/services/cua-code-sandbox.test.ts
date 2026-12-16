import { afterEach, describe, expect, it } from 'vitest'
import { CuaCodeSandboxManager } from './cua-code-sandbox.js'

const managers: CuaCodeSandboxManager[] = []
afterEach(() => {
  while (managers.length) managers.pop()!.close()
})

function createManager(): CuaCodeSandboxManager {
  const m = new CuaCodeSandboxManager()
  managers.push(m)
  return m
}

describe('CuaCodeSandboxManager', () => {
  it('executes multi-step cua scripts, persists state across runs, and resets cleanly', async () => {
    const sandbox = createManager()
    const calls: Array<{ method: string; params: Record<string, unknown> }> = []
    const rpcHandler = async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params })
      if (method === 'list_apps') {
        return { result: { apps: [{ pid: 4242, name: 'Calculator', bundle_id: 'com.apple.calculator' }] } }
      }
      if (method === 'list_windows') {
        return { result: { windows: [{ pid: 4242, window_id: 99, title: 'Calculator' }] } }
      }
      if (method === 'click') {
        return { result: { ok: true, clicked: params.element_token } }
      }
      return { result: { ok: true } }
    }

    const run1 = await sandbox.run({
      threadId: 'thr_sandbox_1',
      code: `
        const app = await cua.getApp('Calculator');
        const win = await app.window();
        state.win = win;
        for (const tok of ['s1:1', 's1:2']) {
          await win.click(tok);
        }
        inspect('done step 1', { pid: app.pid, wid: win.windowId });
        return { pid: app.pid };
      `,
      rpcHandler
    })

    expect(run1.ok).toBe(true)
    expect(run1.value).toEqual({ pid: 4242 })
    expect(run1.rpcCalls).toBe(4)
    expect(run1.inspected).toContain('done step 1')
    expect(calls.map((c) => c.method)).toEqual(['list_apps', 'list_windows', 'click', 'click'])

    // Second run reuses persisted `state.win` without re-querying apps/windows
    const run2 = await sandbox.run({
      threadId: 'thr_sandbox_1',
      code: `
        await state.win.click('s1:3');
        return state.win.windowId;
      `,
      rpcHandler
    })
    expect(run2.ok).toBe(true)
    expect(run2.value).toBe(99)
    expect(run2.rpcCalls).toBe(1)

    // Reset destroys worker context
    expect(sandbox.reset('thr_sandbox_1')).toBe(true)
    const run3 = await sandbox.run({
      threadId: 'thr_sandbox_1',
      code: `return typeof state.win;`,
      rpcHandler
    })
    expect(run3.ok).toBe(true)
    expect(run3.value).toBe('undefined')
  })

  it('blocks access to host Node globals (process, require, eval, fetch)', async () => {
    const sandbox = createManager()
    const run = await sandbox.run({
      threadId: 'thr_sandbox_sec',
      code: `
        return {
          hasProcess: typeof process,
          hasRequire: typeof require,
          hasFetch: typeof fetch
        };
      `,
      rpcHandler: async () => ({ result: {} })
    })
    expect(run.ok).toBe(true)
    expect(run.value).toEqual({
      hasProcess: 'undefined',
      hasRequire: 'undefined',
      hasFetch: 'undefined'
    })

    // codeGeneration: { strings: false } blocks dynamic Function/eval
    const evalAttempt = await sandbox.run({
      threadId: 'thr_sandbox_sec',
      code: `return new Function('return 1')();`,
      rpcHandler: async () => ({ result: {} })
    })
    expect(evalAttempt.ok).toBe(false)
  })

  it('supports direct top-level cua.pressKey / cua.click / cua.runSteps / cua.getWindowState helpers', async () => {
    const sandbox = createManager()
    const calls: Array<{ method: string; params: Record<string, unknown> }> = []
    const run = await sandbox.run({
      threadId: 'thr_sandbox_flat',
      code: `
        await cua.bringToFront({ pid: 69564, window_id: 4514 });
        await cua.click({ pid: 69564, window_id: 4514, x: 500, y: 400 });
        await cua.pressKey({ pid: 69564, window_id: 4514, key: 'down' });
        await cua.pressKey('right', { pid: 69564, window_id: 4514 });
        await cua.runSteps([{ tool: 'press_key', args: { key: 'left' } }], { pid: 69564, window_id: 4514 });
        return 'played';
      `,
      rpcHandler: async (method, params) => {
        calls.push({ method, params })
        return { result: { ok: true } }
      }
    })
    expect(run.ok).toBe(true)
    expect(run.value).toBe('played')
    expect(calls.map((c) => c.method)).toEqual(['bring_to_front', 'click', 'press_key', 'press_key', 'run_steps'])
    expect(calls[2]!.params).toEqual({ pid: 69564, window_id: 4514, key: 'down' })
    expect(calls[3]!.params).toEqual({ pid: 69564, window_id: 4514, key: 'right' })
  })
})
