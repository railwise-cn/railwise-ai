import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CuaDriverCapabilityConfig,
  parseCuaApprovalSummary,
  type CuaActivitySnapshot
} from '../../contracts/cua-driver.js'
import type { ToolHostContext } from '../../ports/tool-host.js'
import { CuaCodeSandboxManager } from '../../services/cua-code-sandbox.js'
import { CuaTreeDiffEngine } from '../../services/cua-tree-diff.js'
import { buildCuaDriverToolProvider, normalizeCuaDriverArgs } from './cua-driver-tool-provider.js'

const ONE_BY_ONE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

const tempDirs: string[] = []
const sandboxes: CuaCodeSandboxManager[] = []
afterEach(() => {
  while (sandboxes.length) sandboxes.pop()!.close()
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

function makeContext(overrides: Partial<ToolHostContext> = {}): ToolHostContext {
  return {
    threadId: 'thr_cua_test',
    turnId: 'turn_1',
    workspace: '/tmp',
    approvalPolicy: 'auto',
    sandboxMode: 'workspace-write',
    abortSignal: new AbortController().signal,
    awaitApproval: async () => 'allow',
    ...overrides
  }
}

describe('CuaDriverToolProvider', () => {
  it('blocks RailWise self-targeting and sensitive credential apps unconditionally', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kun-cua-guard-'))
    tempDirs.push(dir)
    const sandbox = new CuaCodeSandboxManager()
    sandboxes.push(sandbox)
    const cfg = CuaDriverCapabilityConfig.parse({
      enabled: true,
      state: 'ready',
      executablePath: '/usr/local/bin/cua-driver',
      executionMode: 'act'
    })
    const dispatched: string[] = []
    const provider = buildCuaDriverToolProvider({
      config: () => cfg,
      dataDir: dir,
      sandbox,
      treeDiff: new CuaTreeDiffEngine(),
      selfPids: () => new Set([7777]),
      getClient: async () => ({
        callTool: async ({ name }) => {
          dispatched.push(name)
          if (name === 'list_apps') {
            return {
              content: [{
                type: 'text',
                text: JSON.stringify({
                  apps: [
                    { pid: 7777, name: 'RailWise AI', bundle_id: 'com.wangjiawei508.workgpt' },
                    { pid: 8888, name: 'Keychain Access', bundle_id: 'com.apple.keychainaccess' },
                    { pid: 9999, name: 'Calculator', bundle_id: 'com.apple.calculator' }
                  ]
                })
              }]
            }
          }
          return { content: [{ type: 'text', text: 'ok' }] }
        }
      })
    })

    const listApps = provider.tools.find((t) => t.name === 'cua_list_apps')!
    await listApps.execute({}, makeContext())

    const click = provider.tools.find((t) => t.name === 'cua_click')!
    await expect(
      click.execute({ target: { kind: 'window', pid: 7777, window_id: 1 }, x: 10, y: 10 }, makeContext())
    ).rejects.toMatchObject({ code: 'cua_self_target_blocked' })

    await expect(
      click.execute({ target: { kind: 'window', pid: 8888, window_id: 2 }, x: 10, y: 10 }, makeContext())
    ).rejects.toMatchObject({ code: 'cua_sensitive_target_blocked' })

    // Neither blocked call ever reached the underlying driver
    expect(dispatched).toEqual(['list_apps'])
  })

  it('blocks act mutations in read-only sandbox or observe-only config, and enforces per-app grants + approvals', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kun-cua-auth-'))
    tempDirs.push(dir)
    const sandbox = new CuaCodeSandboxManager()
    sandboxes.push(sandbox)
    let cfg = CuaDriverCapabilityConfig.parse({
      enabled: true,
      state: 'ready',
      executablePath: '/usr/local/bin/cua-driver',
      executionMode: 'observe',
      appGrants: [
        {
          appId: 'com.blocked.app',
          displayName: 'Blocked App',
          decision: 'deny',
          scope: 'persistent',
          updatedAt: '2026-12-15T00:00:00.000Z'
        },
        {
          appId: 'com.apple.calculator',
          displayName: 'Calculator',
          decision: 'allow_act',
          scope: 'persistent',
          updatedAt: '2026-12-15T00:00:00.000Z'
        }
      ]
    })
    const activities: CuaActivitySnapshot[] = []
    const driverCalls: Array<{ name: string; arguments: Record<string, unknown> }> = []
    const provider = buildCuaDriverToolProvider({
      config: () => cfg,
      dataDir: dir,
      sandbox,
      treeDiff: new CuaTreeDiffEngine(),
      onActivity: (snap) => activities.push(snap),
      getClient: async () => ({
        callTool: async (input) => {
          driverCalls.push(input)
          if (input.name === 'list_apps') {
            return {
              content: [{
                type: 'text',
                text: JSON.stringify({
                  apps: [
                    { pid: 101, name: 'Calculator', bundle_id: 'com.apple.calculator', launch_path: '/System/Applications/Calculator.app' },
                    { pid: 102, name: 'Blocked App', bundle_id: 'com.blocked.app' },
                    { pid: 103, name: 'Notes', bundle_id: 'com.apple.Notes', launch_path: '/System/Applications/Notes.app' }
                  ]
                })
              }]
            }
          }
          if (input.name === 'get_window_state') {
            return {
              content: [
                { type: 'text', text: 'snapshot_id: s001\n[1] button "7"\n[2] statictext "0"' },
                { type: 'image', data: ONE_BY_ONE_PNG_BASE64, mimeType: 'image/png' }
              ]
            }
          }
          return { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] }
        }
      })
    })

    const listApps = provider.tools.find((t) => t.name === 'cua_list_apps')!
    const getState = provider.tools.find((t) => t.name === 'cua_get_window_state')!
    const click = provider.tools.find((t) => t.name === 'cua_click')!
    await listApps.execute({}, makeContext())

    // Observe-only config blocks click even on allow_act app
    await expect(
      click.execute({ target: { kind: 'window', pid: 101, window_id: 1 }, element_token: 's001:1' }, makeContext())
    ).rejects.toMatchObject({ code: 'cua_observe_only_mode' })

    // Granted app observe works without prompting and extracts durable screenshot ref + activity preview
    let promptCount = 0
    const stateRes = await getState.execute(
      { pid: 101, window_id: 1 },
      makeContext({ awaitApproval: async () => { promptCount += 1; return 'allow' } })
    )
    expect(promptCount).toBe(0)
    expect(stateRes.images).toHaveLength(1)
    expect(activities.some((a) => Boolean(a.previewImagePath))).toBe(true)

    // Denied app blocks even observe
    await expect(getState.execute({ pid: 102, window_id: 2 }, makeContext())).rejects.toMatchObject({
      code: 'cua_app_denied'
    })

    // Switch to act mode: pre-granted Calculator runs background click seamlessly under auto policy
    cfg = { ...cfg, executionMode: 'act' }
    await click.execute(
      { target: { kind: 'window', pid: 101, window_id: 1 }, element_token: 's001:1' },
      makeContext({ awaitApproval: async () => { promptCount += 1; return 'allow' } })
    )
    expect(promptCount).toBe(0)
    expect(driverCalls[driverCalls.length - 1]!.arguments.delivery_mode).toBe('background')

    // Read-only sandbox STILL blocks act even when config.executionMode === 'act'
    await expect(
      click.execute(
        { target: { kind: 'window', pid: 101, window_id: 1 }, element_token: 's001:1' },
        makeContext({ sandboxMode: 'read-only' })
      )
    ).rejects.toMatchObject({ code: 'cua_observe_only_mode' })

    // Unapproved app (Notes) triggers structured CUA approval metadata with executablePath
    let seenSummary = ''
    await click.execute(
      { target: { kind: 'window', pid: 103, window_id: 3 }, element_token: 's002:1' },
      makeContext({
        awaitApproval: async (req) => {
          seenSummary = req.summary
          return 'allow'
        }
      })
    )
    const parsedMeta = parseCuaApprovalSummary(seenSummary)
    expect(parsedMeta.meta?.appId).toBe('com.apple.Notes')
    expect(parsedMeta.meta?.executablePath).toBe('/System/Applications/Notes.app')
    expect(parsedMeta.meta?.access).toBe('act')
  })

  it('routes cua_run_code calls through the exact same guardrails and returns captured screenshots', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kun-cua-code-'))
    tempDirs.push(dir)
    const sandbox = new CuaCodeSandboxManager()
    sandboxes.push(sandbox)
    const cfg = CuaDriverCapabilityConfig.parse({
      enabled: true,
      state: 'ready',
      executablePath: '/usr/local/bin/cua-driver',
      executionMode: 'act',
      appGrants: [
        {
          appId: 'com.apple.calculator',
          displayName: 'Calculator',
          decision: 'allow_act',
          scope: 'persistent',
          updatedAt: '2026-12-15T00:00:00.000Z'
        }
      ]
    })
    const provider = buildCuaDriverToolProvider({
      config: () => cfg,
      dataDir: dir,
      sandbox,
      treeDiff: new CuaTreeDiffEngine(),
      selfPids: () => new Set([7777]),
      getClient: async () => ({
        callTool: async ({ name }) => {
          if (name === 'list_apps') {
            return {
              content: [{
                type: 'text',
                text: JSON.stringify({
                  apps: [
                    { pid: 7777, name: 'RailWise AI', bundle_id: 'com.wangjiawei508.workgpt' },
                    { pid: 101, name: 'Calculator', bundle_id: 'com.apple.calculator' }
                  ]
                })
              }]
            }
          }
          if (name === 'list_windows') {
            return { content: [{ type: 'text', text: JSON.stringify({ windows: [{ pid: 101, window_id: 5, title: 'Calculator' }] }) }] }
          }
          if (name === 'get_window_state') {
            return {
              content: [
                { type: 'text', text: 'snapshot_id: s100\n[1] statictext "42"' },
                { type: 'image', data: ONE_BY_ONE_PNG_BASE64, mimeType: 'image/png' }
              ]
            }
          }
          return { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] }
        }
      })
    })

    const runCode = provider.tools.find((t) => t.name === 'cua_run_code')!
    const okRes = await runCode.execute(
      {
        code: `
          const calc = await cua.getApp('Calculator');
          const win = await calc.window();
          const snap = await win.screenshot();
          inspect('captured', snap);
          return win.title;
        `
      },
      makeContext()
    )
    expect(okRes.isError).toBe(false)
    expect(okRes.images).toHaveLength(1)
    expect((okRes.output as { value: unknown }).value).toBe('Calculator')

    // Even inside cua_run_code, trying to click RailWise AI itself is blocked!
    const blockedRes = await runCode.execute(
      {
        code: `
          await cua.call('click', { target: { kind: 'window', pid: 7777, window_id: 1 }, x: 5, y: 5 });
        `
      },
      makeContext()
    )
    expect(blockedRes.isError).toBe(true)
    expect(String((blockedRes.output as { error?: string }).error)).toContain('RailWise AI')
  })

  it('always advertises cua_setup_status when disabled/uninstalled and emits setup_needed activity', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kun-cua-setup-'))
    tempDirs.push(dir)
    const sandbox = new CuaCodeSandboxManager()
    sandboxes.push(sandbox)
    const cfg = CuaDriverCapabilityConfig.parse({ enabled: false, state: 'not_installed' })
    const activities: CuaActivitySnapshot[] = []
    const provider = buildCuaDriverToolProvider({
      config: () => cfg,
      dataDir: dir,
      sandbox,
      treeDiff: new CuaTreeDiffEngine(),
      onActivity: (snap) => activities.push(snap),
      getClient: async () => { throw new Error('must not spawn driver') }
    })

    expect(provider.enabled).toBe(true)
    expect(provider.available).toBe(true)
    const setupTool = provider.tools.find((t) => t.name === 'cua_setup_status')!
    const clickTool = provider.tools.find((t) => t.name === 'cua_click')!
    expect(setupTool.shouldAdvertise?.(makeContext())).toBe(true)
    expect(setupTool.shouldAdvertise?.(makeContext({ threadMode: 'plan' }))).toBe(false)
    expect(clickTool.shouldAdvertise?.(makeContext())).toBe(false)

    const res = await setupTool.execute({ intent: '打开计算器' }, makeContext())
    expect(res.output).toMatchObject({ ready: false, state: 'not_installed', doNotUseOsascriptFallback: true })
    expect(activities.some((a) => a.phase === 'setup_needed')).toBe(true)
  })

  it('normalizes tool args strictly for cua-driver 0.76.1, auto-escalates foreground fallback, and avoids re-prompting granted apps', async () => {
    // 1. Schema normalization checks
    expect(normalizeCuaDriverArgs('click', { pid: '101', window_id: '5', element_token: 's00000001:3', click_count: 2 })).toEqual({
      pid: 101,
      element_token: 's00000001:3',
      count: 2,
      delivery_mode: 'background'
    })
    expect(normalizeCuaDriverArgs('launch_app', { app: 'com.apple.calculator', background: true })).toEqual({
      bundle_id: 'com.apple.calculator'
    })
    expect(normalizeCuaDriverArgs('launch_app', { app: 'Calculator', background: false })).toEqual({
      name: 'Calculator'
    })
    expect(normalizeCuaDriverArgs('scroll', { pid: 101, window_id: '7', delta_y: -5 })).toEqual({
      pid: 101,
      window_id: 7,
      direction: 'up',
      amount: 5,
      delivery_mode: 'background'
    })
    expect(normalizeCuaDriverArgs('drag', { pid: 101, window_id: 7, from: { x: 10, y: 20 }, to: { x: 30, y: 40 } })).toEqual({
      pid: 101,
      window_id: 7,
      from_x: 10,
      from_y: 20,
      to_x: 30,
      to_y: 40,
      delivery_mode: 'background'
    })
    expect(normalizeCuaDriverArgs('get_desktop_state', { display_id: 'primary', include_screenshot: true, max_image_dimension: 1280 })).toEqual({
      max_image_dimension: 1280
    })
    expect(normalizeCuaDriverArgs('run_steps', { pid: 101, window_id: '7', steps: [{ tool: 'click', args: { click_count: 2, x: 5, y: 6 } }] }, 'smart_background')).toMatchObject({
      pid: 101,
      window_id: 7,
      foreground_fallback: true,
      delivery_mode: 'background',
      steps: [{ tool: 'click', args: { count: 2, x: 5, y: 6, delivery_mode: 'background' } }]
    })

    // 2. Smart foreground fallback + no repeated prompt on pre-granted app under on-request policy
    const dir = mkdtempSync(join(tmpdir(), 'kun-cua-smart-'))
    tempDirs.push(dir)
    const sandbox = new CuaCodeSandboxManager()
    sandboxes.push(sandbox)
    const cfg = CuaDriverCapabilityConfig.parse({
      enabled: true,
      state: 'ready',
      executablePath: '/usr/local/bin/cua-driver',
      executionMode: 'act',
      deliveryPreference: 'smart_background',
      appGrants: [
        {
          appId: 'com.google.Chrome',
          displayName: 'Chrome',
          decision: 'allow_act',
          scope: 'persistent',
          updatedAt: '2026-12-15T00:00:00.000Z'
        }
      ]
    })
    const calls: Array<{ name: string; arguments: Record<string, unknown> }> = []
    let clickAttempts = 0
    const provider = buildCuaDriverToolProvider({
      config: () => cfg,
      dataDir: dir,
      sandbox,
      treeDiff: new CuaTreeDiffEngine(),
      getClient: async () => ({
        callTool: async (input) => {
          calls.push(input)
          if (input.name === 'list_apps') {
            return { content: [{ type: 'text', text: JSON.stringify({ apps: [{ pid: 200, name: 'Chrome', bundle_id: 'com.google.Chrome' }] }) }] }
          }
          if (input.name === 'click') {
            clickAttempts += 1
            if (clickAttempts === 1) {
              return { isError: true, content: [{ type: 'text', text: 'background_unavailable: Electron/Chromium ignores background input, retry foreground' }] }
            }
            return { content: [{ type: 'text', text: JSON.stringify({ ok: true, delivery: 'foreground' }) }] }
          }
          return { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] }
        }
      })
    })
    await provider.tools.find((t) => t.name === 'cua_list_apps')!.execute({}, makeContext())
    let prompts = 0
    const click = provider.tools.find((t) => t.name === 'cua_click')!
    const clickRes = await click.execute(
      { pid: 200, window_id: 9, x: 50, y: 60 },
      makeContext({ approvalPolicy: 'on-request', awaitApproval: async () => { prompts += 1; return 'allow' } })
    )
    expect(clickRes.isError).toBe(false)
    expect(prompts).toBe(0) // Pre-granted app does NOT re-prompt on routine click!
    const clickCalls = calls.filter((c) => c.name === 'click')
    expect(clickCalls).toHaveLength(2)
    expect(clickCalls[0]!.arguments.delivery_mode).toBe('background')
    expect(clickCalls[1]!.arguments.delivery_mode).toBe('foreground')

    // Destructive hotkey (Cmd+Q) STILL prompts even on a pre-granted app!
    const hotkey = provider.tools.find((t) => t.name === 'cua_hotkey')!
    await hotkey.execute(
      { pid: 200, window_id: 9, keys: ['cmd', 'q'] },
      makeContext({ approvalPolicy: 'on-request', awaitApproval: async () => { prompts += 1; return 'allow' } })
    )
    expect(prompts).toBe(1)
  })
})
