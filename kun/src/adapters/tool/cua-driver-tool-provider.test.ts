import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CuaDriverCapabilityConfig,
  parseCuaApprovalSummary,
  type CuaActivitySnapshot
} from '../../contracts/cua-driver.js'
import type { ToolHostContext } from '../../ports/tool-host.js'
import { CuaCodeSandboxManager } from '../../services/cua-code-sandbox.js'
import { CuaTreeDiffEngine } from '../../services/cua-tree-diff.js'
import {
  buildCuaDriverToolProvider,
  computePngPixelDiff,
  convertRelativeToDeliveredPoint,
  isBlockedBrowserScriptPayload,
  normalizeCuaDriverArgs,
  normalizeCuaKeyName,
  resolveCrossPlatformAppLaunch
} from './cua-driver-tool-provider.js'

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
      deliveryPreference: 'smart_background',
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
    // 1. Schema normalization checks (default is now foreground; smart_background still maps to background)
    expect(normalizeCuaDriverArgs('click', { pid: '101', window_id: '5', element_token: 's00000001:3', click_count: 2 })).toEqual({
      pid: 101,
      element_token: 's00000001:3',
      count: 2,
      delivery_mode: 'foreground'
    })
    expect(normalizeCuaDriverArgs('click', { pid: '101', window_id: '5', element_token: 's00000001:3', click_count: 2 }, 'smart_background')).toEqual({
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
    expect(normalizeCuaDriverArgs('scroll', { pid: 101, window_id: '7', delta_y: -5 }, 'smart_background')).toEqual({
      pid: 101,
      window_id: 7,
      direction: 'up',
      amount: 5,
      delivery_mode: 'background'
    })
    expect(normalizeCuaDriverArgs('drag', { pid: 101, window_id: 7, from: { x: 10, y: 20 }, to: { x: 30, y: 40 } }, 'smart_background')).toEqual({
      pid: 101,
      window_id: 7,
      from_x: 10,
      from_y: 20,
      to_x: 30,
      to_y: 40,
      delivery_mode: 'background'
    })
    expect(normalizeCuaDriverArgs('drag', { pid: 101, window_id: 7, scope: 'desktop', relative: true, from_x: 10, from_y: 20, to_x: 30, to_y: 40 })).toEqual({
      scope: 'desktop',
      from_x: 10,
      from_y: 20,
      to_x: 30,
      to_y: 40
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
          appId: 'com.example.CustomCanvasApp',
          displayName: 'CustomCanvasApp',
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
            return { content: [{ type: 'text', text: JSON.stringify({ apps: [{ pid: 200, name: 'CustomCanvasApp', bundle_id: 'com.example.CustomCanvasApp' }] }) }] }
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

  it('enriches get_window_state with tree_format=both internally, strips bulky elements before returning to LLM, and emits waypoints + readable step labels on run_steps', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kun-cua-waypoints-'))
    tempDirs.push(dir)
    const sandbox = new CuaCodeSandboxManager()
    sandboxes.push(sandbox)
    const cfg = CuaDriverCapabilityConfig.parse({
      enabled: true,
      state: 'ready',
      executablePath: '/usr/local/bin/cua-driver',
      executionMode: 'act',
      deliveryPreference: 'foreground'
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
            return { structuredContent: { apps: [{ pid: 48913, name: '计算器', bundle_id: 'com.apple.calculator' }] }, content: [] }
          }
          if (input.name === 'list_windows') {
            return {
              structuredContent: {
                windows: [{ pid: 48913, window_id: 4266, title: '计算器', bounds: { x: 510, y: 507, width: 230, height: 408 } }]
              },
              content: []
            }
          }
          if (input.name === 'get_window_state') {
            return {
              structuredContent: {
                pid: 48913,
                window_id: 4266,
                snapshot_id: 's00000001',
                tree_format: 'both',
                tree_markdown: '- [14] AXButton (1)\n- [15] AXButton (2)\n- [21] AXButton (等于)',
                elements: [
                  { element_token: 's00000001:14', label: '1', frame: { x: 520, y: 740, width: 44, height: 44 } },
                  { element_token: 's00000001:15', label: '2', frame: { x: 572, y: 740, width: 44, height: 44 } },
                  { element_token: 's00000001:21', label: '等于', frame: { x: 676, y: 840, width: 44, height: 44 } }
                ]
              },
              content: [{ type: 'text', text: 'snapshot_id=s00000001' }]
            }
          }
          return { structuredContent: { ok: true }, content: [{ type: 'text', text: 'run_steps: 3/3 ok' }] }
        }
      })
    })

    await provider.tools.find((t) => t.name === 'cua_list_apps')!.execute({}, makeContext())
    await provider.tools.find((t) => t.name === 'cua_list_windows')!.execute({ pid: 48913 }, makeContext())
    const gwsRes = await provider.tools.find((t) => t.name === 'cua_get_window_state')!.execute({ pid: 48913, window_id: 4266 }, makeContext())
    // Driver received tree_format: 'both', but LLM result stripped `elements` to save tokens!
    const gwsCall = driverCalls.find((c) => c.name === 'get_window_state')!
    expect(gwsCall.arguments.tree_format).toBe('both')
    const sc = (gwsRes.output as { structuredContent?: Record<string, unknown> }).structuredContent
    expect(sc?.elements).toBeUndefined()
    expect(sc?.tree_format).toBe('markdown')
    const textContent = ((gwsRes.output as { content?: Array<{ text?: string }> }).content ?? [])
      .map((p) => p.text ?? '')
      .join('\n')
    // Restored element_token format hint line after stripping elements
    expect(textContent).toContain('element_token for row [N] = s00000001:N')

    await provider.tools.find((t) => t.name === 'cua_run_steps')!.execute(
      {
        pid: 48913,
        window_id: 4266,
        steps: [
          { tool: 'click', args: { element_token: 's00000001:14' } },
          { tool: 'click', args: { element_token: 's00000001:15' } },
          { tool: 'click', args: { element_token: 's00000001:21' } }
        ]
      },
      makeContext()
    )
    const runStepsCall = driverCalls.find((c) => c.name === 'run_steps')!
    // Foreground multi-step defaults to smooth 220ms pacing so user sees cursor click each button
    expect(runStepsCall.arguments.delay_ms).toBe(220)
    const runStepActivity = activities.find((a) => a.actionKind === 'run_steps')
    expect(runStepActivity?.actionSummary).toContain('1 → 2 → 等于')
    expect(runStepActivity?.actionWaypoints).toEqual([
      { x: 32, y: 255, label: '1' },
      { x: 84, y: 255, label: '2' },
      { x: 188, y: 355, label: '等于' }
    ])
  })

  it('routes Chromium browser interactive inputs directly to foreground under smart_background, preserves run_steps foreground mode, and qualifies bare element_tokens', async () => {
    // 1. Explicit run_steps delivery_mode: 'foreground' MUST NOT be overwritten back to 'background' on inner steps!
    expect(
      normalizeCuaDriverArgs(
        'run_steps',
        {
          pid: 69564,
          window_id: 4514,
          delivery_mode: 'foreground',
          steps: [{ tool: 'press_key', args: { key: 'down' } }]
        },
        'smart_background'
      )
    ).toMatchObject({
      delivery_mode: 'foreground',
      steps: [{ tool: 'press_key', args: { key: 'down', delivery_mode: 'foreground' } }]
    })

    // 2. Chrome web game (e.g. 2048) automatically gets foreground delivery on first try + bare token auto-qualification
    const dir = mkdtempSync(join(tmpdir(), 'kun-cua-chrome-'))
    tempDirs.push(dir)
    const sandbox = new CuaCodeSandboxManager()
    sandboxes.push(sandbox)
    const cfg = CuaDriverCapabilityConfig.parse({
      enabled: true,
      state: 'ready',
      executablePath: '/usr/local/bin/cua-driver',
      executionMode: 'act',
      deliveryPreference: 'smart_background'
    })
    const driverCalls: Array<{ name: string; arguments: Record<string, unknown> }> = []
    const provider = buildCuaDriverToolProvider({
      config: () => cfg,
      dataDir: dir,
      sandbox,
      treeDiff: new CuaTreeDiffEngine(),
      getClient: async () => ({
        callTool: async (input) => {
          driverCalls.push(input)
          if (input.name === 'list_apps') {
            return { structuredContent: { apps: [{ pid: 69564, name: 'Google Chrome', bundle_id: 'com.google.Chrome' }] }, content: [] }
          }
          if (input.name === 'list_windows') {
            return {
              structuredContent: {
                windows: [{ pid: 69564, window_id: 4514, title: '2048 Game', bounds: { x: 100, y: 100, width: 1200, height: 800 } }]
              },
              content: []
            }
          }
          if (input.name === 'get_window_state') {
            return {
              structuredContent: {
                pid: 69564,
                window_id: 4514,
                snapshot_id: 's00000009',
                tree_format: 'both',
                tree_markdown: '- [5] AXButton "New Game"',
                elements: [{ element_token: 's00000009:5', label: 'New Game', frame: { x: 800, y: 200, width: 120, height: 40 } }]
              },
              content: [{ type: 'text', text: 'window_id=4514 pid=69564 snapshot_id=s00000009\n- [5] AXButton "New Game"' }]
            }
          }
          return { structuredContent: { ok: true }, content: [{ type: 'text', text: 'ok' }] }
        }
      })
    })

    await provider.tools.find((t) => t.name === 'cua_list_apps')!.execute({}, makeContext())
    await provider.tools.find((t) => t.name === 'cua_list_windows')!.execute({ pid: 69564 }, makeContext())
    await provider.tools.find((t) => t.name === 'cua_get_window_state')!.execute({ pid: 69564, window_id: 4514 }, makeContext())

    // Bare numeric token "5" auto-qualifies to "s00000009:5", AND Chrome click automatically uses foreground!
    await provider.tools.find((t) => t.name === 'cua_click')!.execute({ pid: 69564, window_id: 4514, element_token: '5' }, makeContext())
    const clickCall = driverCalls.find((c) => c.name === 'click')!
    expect(clickCall.arguments.element_token).toBe('s00000009:5')
    expect(clickCall.arguments.delivery_mode).toBe('foreground')

    // Chrome press_key & run_steps automatically use foreground on first try!
    await provider.tools.find((t) => t.name === 'cua_run_steps')!.execute(
      { pid: 69564, window_id: 4514, steps: [{ tool: 'press_key', args: { key: 'down' } }, { tool: 'press_key', args: { key: 'right' } }] },
      makeContext()
    )
    const stepsCall = driverCalls.find((c) => c.name === 'run_steps')!
    expect(stepsCall.arguments.delivery_mode).toBe('foreground')
    expect((stepsCall.arguments.steps as Array<{ args: { delivery_mode: string } }>)[0]!.args.delivery_mode).toBe('foreground')
  })

  it('hard-blocks javascript:/data: script injection in type_text, set_value, launch_app, and run_steps while emitting drag waypoints and readable key summaries', async () => {
    expect(isBlockedBrowserScriptPayload('javascript:document.title=JSON.stringify(localStorage)')).toBe(true)
    expect(isBlockedBrowserScriptPayload('  JavaScript : void(0)')).toBe(true)
    expect(isBlockedBrowserScriptPayload('javascript:\nalert(1)')).toBe(true)
    expect(isBlockedBrowserScriptPayload('vbscript:msgbox(1)')).toBe(true)
    expect(isBlockedBrowserScriptPayload('data:text/html,<script>alert(1)</script>')).toBe(true)
    expect(isBlockedBrowserScriptPayload('https://2048game.com')).toBe(false)
    expect(isBlockedBrowserScriptPayload('I love JavaScript tutorials')).toBe(false)
    expect(isBlockedBrowserScriptPayload('2048 游戏攻略')).toBe(false)

    const dir = mkdtempSync(join(tmpdir(), 'kun-cua-guard-'))
    tempDirs.push(dir)
    const sandbox = new CuaCodeSandboxManager()
    sandboxes.push(sandbox)
    const cfg = CuaDriverCapabilityConfig.parse({
      enabled: true,
      state: 'ready',
      executablePath: '/usr/local/bin/cua-driver',
      executionMode: 'act',
      deliveryPreference: 'smart_background'
    })
    const driverCalls: Array<{ name: string; arguments: Record<string, unknown> }> = []
    const activities: CuaActivitySnapshot[] = []
    const provider = buildCuaDriverToolProvider({
      config: () => cfg,
      dataDir: dir,
      sandbox,
      treeDiff: new CuaTreeDiffEngine(),
      onActivity: (snap) => { activities.push(snap) },
      getClient: async () => ({
        callTool: async (input) => {
          driverCalls.push(input)
          if (input.name === 'list_apps') {
            return { structuredContent: { apps: [{ pid: 69564, name: 'Google Chrome', bundle_id: 'com.google.Chrome' }] }, content: [] }
          }
          if (input.name === 'list_windows') {
            return {
              structuredContent: {
                windows: [{ pid: 69564, window_id: 4514, title: '2048 Game', bounds: { x: 100, y: 100, width: 1200, height: 800 } }]
              },
              content: []
            }
          }
          return { structuredContent: { ok: true }, content: [{ type: 'text', text: 'ok' }] }
        }
      })
    })

    await provider.tools.find((t) => t.name === 'cua_list_apps')!.execute({}, makeContext())
    await provider.tools.find((t) => t.name === 'cua_list_windows')!.execute({ pid: 69564 }, makeContext())

    // 1. Direct javascript: injection via type_text is rejected BEFORE calling driver
    await expect(
      provider.tools.find((t) => t.name === 'cua_type_text')!.execute(
        { pid: 69564, window_id: 4514, text: 'javascript:document.title=JSON.stringify(localStorage)' },
        makeContext()
      )
    ).rejects.toMatchObject({ code: 'cua_script_injection_blocked' })

    // 2. javascript: inside set_value is rejected
    await expect(
      provider.tools.find((t) => t.name === 'cua_set_value')!.execute(
        { pid: 69564, element_token: 's00000001:5', value: 'javascript:void(0)' },
        makeContext()
      )
    ).rejects.toMatchObject({ code: 'cua_script_injection_blocked' })

    // 3. javascript: hidden inside run_steps is rejected
    await expect(
      provider.tools.find((t) => t.name === 'cua_run_steps')!.execute(
        {
          pid: 69564,
          window_id: 4514,
          steps: [
            { tool: 'hotkey', args: { keys: ['cmd', 'l'] } },
            { tool: 'type_text', args: { text: 'javascript:window.GameManager' } }
          ]
        },
        makeContext()
      )
    ).rejects.toMatchObject({ code: 'cua_script_injection_blocked' })

    // 4. javascript: in launch_app urls is rejected
    await expect(
      provider.tools.find((t) => t.name === 'cua_launch_app')!.execute(
        { bundle_id: 'com.google.Chrome', urls: ['javascript:alert(1)'] },
        makeContext()
      )
    ).rejects.toMatchObject({ code: 'cua_script_injection_blocked' })

    expect(driverCalls.filter((c) => ['type_text', 'set_value', 'run_steps', 'launch_app'].includes(c.name))).toHaveLength(0)

    // 5. Normal URL typing still succeeds cleanly
    await provider.tools.find((t) => t.name === 'cua_type_text')!.execute(
      { pid: 69564, window_id: 4514, text: 'https://2048game.com' },
      makeContext()
    )
    expect(driverCalls.some((c) => c.name === 'type_text' && c.arguments.text === 'https://2048game.com')).toBe(true)

    // 6. Drag emits start -> end actionWaypoints; move_cursor and press_key emit crisp telemetry
    await provider.tools.find((t) => t.name === 'cua_drag')!.execute(
      { pid: 69564, window_id: 4514, from_x: 300, from_y: 400, to_x: 620, to_y: 400 },
      makeContext()
    )
    const dragActivity = activities.find((a) => a.actionKind === 'drag')
    expect(dragActivity?.actionWaypoints).toEqual([
      { x: 300, y: 400, label: '拖拽起点' },
      { x: 620, y: 400, label: '拖拽终点' }
    ])
    expect(dragActivity?.actionPoint).toEqual({ x: 620, y: 400 })

    await provider.tools.find((t) => t.name === 'cua_move_cursor')!.execute(
      { pid: 69564, window_id: 4514, x: 450, y: 320 },
      makeContext()
    )
    expect(driverCalls.some((c) => c.name === 'move_cursor' && c.arguments.x === 450 && c.arguments.y === 320)).toBe(true)

    await provider.tools.find((t) => t.name === 'cua_press_key')!.execute(
      { pid: 69564, window_id: 4514, key: 'down' },
      makeContext()
    )
    const keyActivity = activities.find((a) => a.actionKind === 'press_key')
    expect(keyActivity?.actionSummary).toContain('按下 ↓')

    // 7. clipboard_write blocks javascript: injection too, while set_window_frame + get_screen_size + readable run_steps work
    await expect(
      provider.tools.find((t) => t.name === 'cua_clipboard_write')!.execute(
        { text: 'javascript:document.title=1' },
        makeContext()
      )
    ).rejects.toMatchObject({ code: 'cua_script_injection_blocked' })

    await provider.tools.find((t) => t.name === 'cua_get_screen_size')!.execute({}, makeContext())
    expect(driverCalls.some((c) => c.name === 'get_screen_size')).toBe(true)

    await provider.tools.find((t) => t.name === 'cua_set_window_frame')!.execute(
      { pid: 69564, window_id: 4514, x: 0, y: 40, width: 720, height: 860 },
      makeContext()
    )
    expect(driverCalls.some((c) => c.name === 'set_window_frame' && c.arguments.width === 720)).toBe(true)

    expect(normalizeCuaDriverArgs('get_window_state', { pid: 69564, window_id: 4514 })).toMatchObject({
      max_image_dimension: 1280
    })

    await provider.tools.find((t) => t.name === 'cua_run_steps')!.execute(
      {
        pid: 69564,
        window_id: 4514,
        steps: [
          { tool: 'press_key', args: { key: 'left' } },
          { tool: 'drag', args: { from_x: 100, from_y: 200, to_x: 400, to_y: 200 } }
        ]
      },
      makeContext()
    )
    const runStepsActivity = [...activities].reverse().find((a) => a.actionKind === 'run_steps')
    expect(runStepsActivity?.actionSummary).toContain('←')
    expect(runStepsActivity?.actionWaypoints).toEqual([
      { x: 100, y: 200, label: '拖拽起点' },
      { x: 400, y: 200, label: '拖拽终点' }
    ])
  })

  it('supports foreground WYSIWYG desktop-first mode: 0..999 relative coords (no double-scale), cua_draw_path with abort safety, Windows Paint launch+bring_to_front, and seamless session auth with hard guardrails', async () => {
    expect(convertRelativeToDeliveredPoint(500, 500, { deliveredWidth: 1280, deliveredHeight: 720 })).toEqual({ x: 640, y: 360 })
    expect(resolveCrossPlatformAppLaunch({ name: '画图' }, 'win32')).toMatchObject({
      displayName: '画图',
      primaryArgs: { bundle_id: 'Microsoft.Paint_8wekyb3d8bbwe!App' },
      fallbackArgs: { name: 'mspaint.exe' }
    })

    const dir = mkdtempSync(join(tmpdir(), 'kun-cua-fg-win-'))
    tempDirs.push(dir)
    const sandbox = new CuaCodeSandboxManager()
    sandboxes.push(sandbox)
    const cfg = CuaDriverCapabilityConfig.parse({
      enabled: true,
      state: 'ready',
      executablePath: 'C:\\tools\\cua-driver.exe',
      executionMode: 'act'
      // default deliveryPreference is now 'foreground'!
    })
    expect(cfg.deliveryPreference).toBe('foreground')

    const driverCalls: Array<{ name: string; arguments: Record<string, unknown> }> = []
    const activities: CuaActivitySnapshot[] = []
    let launchCalls = 0
    const provider = buildCuaDriverToolProvider({
      config: () => cfg,
      dataDir: dir,
      sandbox,
      treeDiff: new CuaTreeDiffEngine(),
      platform: 'win32',
      onActivity: (snap) => { activities.push(snap) },
      getClient: async () => ({
        callTool: async (input) => {
          driverCalls.push(input)
          if (input.name === 'get_desktop_state') {
            return {
              structuredContent: {
                screenshot_width: 1280,
                screenshot_height: 720,
                screenshot_original_width: 2560,
                screenshot_original_height: 1440
              },
              content: [
                { type: 'text', text: 'desktop captured 1280x720' },
                { type: 'image', data: ONE_BY_ONE_PNG_BASE64, mimeType: 'image/png' }
              ]
            }
          }
          if (input.name === 'launch_app') {
            launchCalls += 1
            // Simulate Win11 Paint AUMID launch returning pid with empty initial windows list
            return {
              structuredContent: { pid: 4321, name: 'Paint', windows: [] },
              content: [{ type: 'text', text: JSON.stringify({ pid: 4321, name: 'Paint', windows: [] }) }]
            }
          }
          if (input.name === 'list_windows') {
            return {
              structuredContent: { windows: [{ pid: 4321, window_id: 9001, title: '无标题 - 画图' }] },
              content: [{ type: 'text', text: JSON.stringify({ windows: [{ pid: 4321, window_id: 9001, title: '无标题 - 画图' }] }) }]
            }
          }
          return { structuredContent: { ok: true }, content: [{ type: 'text', text: 'ok' }] }
        }
      })
    })

    // Streamlined tool advertisement hides cua_run_code in foreground mode
    const ctx = makeContext()
    const runCode = provider.tools.find((t) => t.name === 'cua_run_code')!
    const drawPath = provider.tools.find((t) => t.name === 'cua_draw_path')!
    expect(runCode.shouldAdvertise?.(ctx)).toBe(false)
    expect(drawPath.shouldAdvertise?.(ctx)).toBe(true)

    // 1. Using relative: true BEFORE get_desktop_state returns clear actionable error
    const click = provider.tools.find((t) => t.name === 'cua_click')!
    await expect(click.execute({ x: 500, y: 500, relative: true }, ctx)).rejects.toMatchObject({
      code: 'cua_desktop_screenshot_required'
    })

    // 2. Routine foreground session needs ZERO approval prompts!
    let approvalCount = 0
    const countCtx = makeContext({ awaitApproval: async () => { approvalCount += 1; return 'allow' } })

    const desktopRes = await provider.tools.find((t) => t.name === 'cua_get_desktop_state')!.execute({}, countCtx)
    expect(approvalCount).toBe(0)
    expect(driverCalls[0]).toMatchObject({ name: 'get_desktop_state', arguments: { max_image_dimension: 1280 } })
    expect(JSON.stringify(desktopRes.output)).toContain('[Desktop Coordinate Guide] screenshot=1280x720 (screen=2560x1440)')

    // 3. Windows launch_app("画图") resolves Win11 Paint AUMID, waits for window, and calls bring_to_front!
    await provider.tools.find((t) => t.name === 'cua_launch_app')!.execute({ name: '画图' }, countCtx)
    expect(approvalCount).toBe(0)
    expect(launchCalls).toBe(1)
    expect(driverCalls.some((c) => c.name === 'launch_app' && c.arguments.bundle_id === 'Microsoft.Paint_8wekyb3d8bbwe!App')).toBe(true)
    expect(driverCalls.some((c) => c.name === 'bring_to_front' && c.arguments.pid === 4321 && c.arguments.window_id === 9001)).toBe(true)

    // 4. Relative (500, 500) maps ONCE to delivered (640, 360) with scope='desktop', no pid/window_id/relative!
    await click.execute({ x: 500, y: 500, relative: true }, countCtx)
    const clickCall = driverCalls.find((c) => c.name === 'click')!
    expect(clickCall.arguments).toEqual({ x: 640, y: 360, scope: 'desktop', session: 'RailWise AI' })
    // Activity telemetry maps to true physical screen pixels (1280, 720) for Electron DPI HUD dodge & mouse-override!
    const clickAct = activities.find((a) => a.actionKind === 'click')
    expect(clickAct?.actionPoint).toEqual({ x: 1280, y: 720 })

    // 5. Desktop-scope double_click and right_click translate cleanly to `click` with scope='desktop'
    await provider.tools.find((t) => t.name === 'cua_double_click')!.execute({ x: 250, y: 500, relative: true }, countCtx)
    await provider.tools.find((t) => t.name === 'cua_right_click')!.execute({ x: 750, y: 500, relative: true }, countCtx)
    const desktopClicks = driverCalls.filter((c) => c.name === 'click')
    expect(desktopClicks[1]!.arguments).toMatchObject({ x: 320, y: 360, count: 2, button: 'left', scope: 'desktop' })
    expect(desktopClicks[2]!.arguments).toMatchObject({ x: 960, y: 360, button: 'right', scope: 'desktop' })

    // 6. cua_draw_path draws closed 3-point triangle (3 segments) cleanly in desktop scope
    const drawRes = await drawPath.execute({
      points: [{ x: 400, y: 400 }, { x: 600, y: 400 }, { x: 500, y: 600 }],
      relative: true,
      close: true,
      label: '兔子圆脸'
    }, countCtx)
    expect(drawRes.isError).toBe(false)
    expect(drawRes.output).toMatchObject({ ok: true, segmentsCompleted: 3, closed: true, label: '兔子圆脸' })
    const dragCalls = driverCalls.filter((c) => c.name === 'drag')
    expect(dragCalls).toHaveLength(3)
    expect(dragCalls[0]!.arguments).toMatchObject({ scope: 'desktop', from_x: 512, from_y: 288, to_x: 768, to_y: 288 })
    expect(dragCalls[2]!.arguments).toMatchObject({ scope: 'desktop', from_x: 640, from_y: 432, to_x: 512, to_y: 288 })
    expect(approvalCount).toBe(0)

    // 7. Destructive hotkey (Alt+F4) STILL triggers explicit approval even in seamless foreground mode!
    await provider.tools.find((t) => t.name === 'cua_hotkey')!.execute({ keys: ['alt', 'f4'] }, countCtx)
    expect(approvalCount).toBe(1)

    // 8. Windows CredentialUIBroker / LockApp are hard-blocked unconditionally
    await expect(
      provider.tools.find((t) => t.name === 'cua_launch_app')!.execute({ name: 'CredentialUIBroker.exe' }, countCtx)
    ).rejects.toMatchObject({ code: 'cua_sensitive_target_blocked' })

    // 9. Mid-path abort stops immediately before executing remaining segments
    const abortController = new AbortController()
    abortController.abort(new Error('user_stopped'))
    await expect(
      drawPath.execute(
        { points: [{ x: 100, y: 100 }, { x: 200, y: 200 }, { x: 300, y: 300 }], relative: true },
        makeContext({ abortSignal: abortController.signal })
      )
    ).rejects.toThrow()
  })

  it('allows CUA desktop actions in untrusted external workspaces (workspaceTrust read-only) while still blocking explicit read-only sessions and agents', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kun-cua-workspace-trust-'))
    tempDirs.push(dir)
    const sandbox = new CuaCodeSandboxManager()
    sandboxes.push(sandbox)
    const cfg = CuaDriverCapabilityConfig.parse({
      enabled: true,
      state: 'ready',
      executablePath: '/usr/local/bin/cua-driver',
      executionMode: 'act',
      deliveryPreference: 'foreground'
    })
    const driverCalls: Array<{ name: string; arguments: Record<string, unknown> }> = []
    const provider = buildCuaDriverToolProvider({
      config: () => cfg,
      dataDir: dir,
      sandbox,
      treeDiff: new CuaTreeDiffEngine(),
      getClient: async () => ({
        callTool: async (input) => {
          driverCalls.push(input)
          if (input.name === 'list_windows') {
            return {
              content: [{ type: 'text', text: JSON.stringify({ windows: [{ pid: 700, window_id: 7001, app_name: 'Paint', title: 'Untitled - Paint' }] }) }]
            }
          }
          return { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] }
        }
      })
    })
    const launch = provider.tools.find((t) => t.name === 'cua_launch_app')!
    const setupStatus = provider.tools.find((t) => t.name === 'cua_setup_status')!

    // Case 1: External folder ("Projects") clamped context.sandboxMode to 'read-only',
    // while user selected 免审批 ('danger-full-access') or 默认 ('workspace-write') in the composer.
    // Desktop CUA MUST execute seamlessly with zero approval prompts!
    let approvalCount = 0
    const untrustedFolderCtx = makeContext({
      sandboxMode: 'read-only',
      threadSandboxMode: 'danger-full-access',
      approvalPolicy: 'auto',
      awaitApproval: async () => { approvalCount += 1; return 'allow' }
    })
    const launchRes = await launch.execute({ name: 'Paint' }, untrustedFolderCtx)
    expect(launchRes.isError).toBe(false)
    expect(approvalCount).toBe(0)
    expect(driverCalls.some((c) => c.name === 'launch_app')).toBe(true)

    const statusRes = await setupStatus.execute({}, untrustedFolderCtx)
    expect(statusRes.output).toMatchObject({ ready: true, sessionReadOnly: false })

    // Case 2: User explicitly chose 「仅只读」 or a read-only Review Agent (`threadSandboxMode: 'read-only'`).
    // Desktop CUA mutations MUST remain blocked!
    const explicitReadOnlyCtx = makeContext({
      sandboxMode: 'read-only',
      threadSandboxMode: 'read-only'
    })
    await expect(launch.execute({ name: 'Paint' }, explicitReadOnlyCtx)).rejects.toMatchObject({
      code: 'cua_observe_only_mode'
    })
    const readOnlyStatus = await setupStatus.execute({}, explicitReadOnlyCtx)
    expect(readOnlyStatus.output).toMatchObject({ ready: true, sessionReadOnly: true })

    // Case 3: Legacy caller without threadSandboxMode still respects sandboxMode === 'read-only'.
    await expect(launch.execute({ name: 'Paint' }, makeContext({ sandboxMode: 'read-only' }))).rejects.toMatchObject({
      code: 'cua_observe_only_mode'
    })
  })

  it('handles Win11 mspaint safeSpawn window polling, self-occlusion re-capture, multi-stroke cua_draw_path with post_action_wait=none + auto screenshot, ribbon guard, and non-throwing driver errors', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kun-cua-win11-paint-'))
    tempDirs.push(dir)
    const sandbox = new CuaCodeSandboxManager()
    sandboxes.push(sandbox)
    const cfg = CuaDriverCapabilityConfig.parse({
      enabled: true,
      state: 'ready',
      executablePath: 'C:\\tools\\cua-driver.exe',
      executionMode: 'act',
      deliveryPreference: 'foreground'
    })

    const driverCalls: Array<{ name: string; arguments: Record<string, unknown> }> = []
    const spawned: Array<{ command: string; args: string[] }> = []
    let listWindowsPollCount = 0
    let desktopCaptureCount = 0

    const provider = buildCuaDriverToolProvider({
      config: () => cfg,
      dataDir: dir,
      sandbox,
      treeDiff: new CuaTreeDiffEngine(),
      platform: 'win32',
      selfPids: () => new Set([7777]),
      foregroundTuckSettleMs: 0,
      launchWindowPollIntervalMs: 1,
      spawnSafeApp: async (command, args) => {
        spawned.push({ command, args })
      },
      getClient: async () => ({
        callTool: async (input) => {
          driverCalls.push(input)
          if (input.name === 'launch_app') {
            return { isError: true, content: [{ type: 'text', text: 'packaged launch failed' }] }
          }
          if (input.name === 'list_windows') {
            listWindowsPollCount += 1
            if (listWindowsPollCount === 1) {
              // First poll: Paint hasn't materialized yet
              return { structuredContent: { windows: [{ pid: 7777, window_id: 100, title: 'RailWise AI', bounds: { x: 0, y: 0, width: 1920, height: 1040 } }] } }
            }
            return {
              structuredContent: {
                windows: [
                  { pid: 7777, window_id: 100, title: 'RailWise AI', bounds: { x: 0, y: 0, width: 1920, height: 1040 } },
                  { pid: 5555, window_id: 8888, app_name: 'mspaint.exe', title: '无标题 - 画图', bounds: { x: 0, y: 0, width: 1920, height: 1040 } }
                ]
              }
            }
          }
          if (input.name === 'get_desktop_state') {
            desktopCaptureCount += 1
            // First desktop capture detects RailWise AI still frontmost -> triggers automatic re-front + re-capture!
            if (desktopCaptureCount === 1) {
              return {
                structuredContent: {
                  frontmost_pid: 7777,
                  screenshot_width: 1280,
                  screenshot_height: 720,
                  screenshot_original_width: 1920,
                  screenshot_original_height: 1080
                },
                content: [{ type: 'image', data: ONE_BY_ONE_PNG_BASE64, mimeType: 'image/png' }]
              }
            }
            return {
              structuredContent: {
                active_window: { pid: 5555, window_id: 8888, app_name: 'mspaint.exe', title: '无标题 - 画图', bounds: { x: 0, y: 0, width: 1920, height: 1040 } },
                screenshot_width: 1280,
                screenshot_height: 720,
                screenshot_original_width: 1920,
                screenshot_original_height: 1080
              },
              content: [
                { type: 'text', text: 'desktop captured 1280x720' },
                { type: 'image', data: ONE_BY_ONE_PNG_BASE64, mimeType: 'image/png' }
              ]
            }
          }
          if (input.name === 'click' && input.arguments.x === 999) {
            throw Object.assign(new Error('Request timed out'), { code: 'mcp_timeout' })
          }
          return { structuredContent: { ok: true }, content: [{ type: 'text', text: 'ok' }] }
        }
      })
    })

    const ctx = makeContext()
    const launch = provider.tools.find((t) => t.name === 'cua_launch_app')!
    const getDesktop = provider.tools.find((t) => t.name === 'cua_get_desktop_state')!
    const drawPath = provider.tools.find((t) => t.name === 'cua_draw_path')!
    const click = provider.tools.find((t) => t.name === 'cua_click')!

    // 1. Win11 mspaint falls back to safeSpawn, polls list_windows until real Paint window appears, and brings it to front!
    const launchRes = await launch.execute({ name: '画图' }, ctx)
    expect(launchRes.isError).toBe(false)
    expect(spawned).toEqual([{ command: 'mspaint.exe', args: [] }])
    expect(listWindowsPollCount).toBeGreaterThanOrEqual(2)
    expect(driverCalls.some((c) => c.name === 'bring_to_front' && c.arguments.pid === 5555 && c.arguments.window_id === 8888)).toBe(true)
    const launchPayload = JSON.parse((launchRes.output as { content: Array<{ text: string }> }).content[0]!.text)
    expect(launchPayload).toMatchObject({ ok: true, launched_via: 'safe_spawn_fallback', pid: 5555, window_id: 8888 })

    // 2. Self-occlusion auto-heal: first get_desktop_state saw RailWise (pid 7777), re-fronted Paint and re-captured once!
    const desktopRes = await getDesktop.execute({}, ctx)
    expect(desktopRes.isError).toBe(false)
    expect(desktopCaptureCount).toBe(2)

    // 3. Paint ribbon safe-zone guard blocks strokes that lie entirely inside top ribbon (y < 150px) cleanly without throwing!
    const ribbonRes = await drawPath.execute({
      relative: true,
      points: [{ x: 300, y: 40 }, { x: 500, y: 60 }]
    }, ctx)
    expect(ribbonRes.isError).toBe(true)
    expect(ribbonRes.output).toMatchObject({ ok: false, code: 'cua_canvas_ribbon_overlap', recoverable: true })

    // 4. Invalid path returns structured recoverable error instead of throwing!
    const invalidRes = await drawPath.execute({ relative: true, points: [{ x: 500, y: 500 }] }, ctx)
    expect(invalidRes.isError).toBe(true)
    expect(invalidRes.output).toMatchObject({ ok: false, code: 'cua_invalid_path', recoverable: true })

    // 5. Multi-stroke cua_draw_path batches strokes in 1 call, passes post_action_wait='none', and auto-attaches verification screenshot!
    const multiRes = await drawPath.execute({
      relative: true,
      label: '可爱大象',
      strokes: [
        { label: '大象身体', close: true, points: [{ x: 350, y: 450 }, { x: 600, y: 450 }, { x: 480, y: 650 }] },
        { label: '大象长鼻', points: [{ x: 350, y: 500 }, { x: 250, y: 560 }] }
      ]
    }, ctx)
    expect(multiRes.isError).toBe(false)
    expect(multiRes.output).toMatchObject({
      ok: true,
      strokesCompleted: 2,
      segmentsCompleted: 4,
      verifiedScreenshot: true,
      label: '可爱大象'
    })
    expect(multiRes.images).toHaveLength(1)
    const dragCalls = driverCalls.filter((c) => c.name === 'drag')
    expect(dragCalls).toHaveLength(4)
    // CRITICAL: Windows cua-driver.exe drag schema uses additionalProperties: false and MUST NOT receive `post_action_wait`!
    expect(dragCalls.every((c) => !('post_action_wait' in c.arguments))).toBe(true)

    // 6. Non-abort MCP timeout returns structured recoverable error instead of throwing!
    const timeoutRes = await click.execute({ x: 999, y: 500 }, ctx)
    expect(timeoutRes.isError).toBe(true)
    expect(timeoutRes.output).toMatchObject({ ok: false, code: 'mcp_timeout', recoverable: true })
  })

  it('routes Windows cua_draw_path and desktop cua_drag through Win32PointerDriver with physical screen coordinates, while keeping macOS post_action_wait=none', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kun-cua-win32-native-'))
    tempDirs.push(dir)
    const sandbox = new CuaCodeSandboxManager()
    sandboxes.push(sandbox)
    const cfg = CuaDriverCapabilityConfig.parse({
      enabled: true,
      state: 'ready',
      executablePath: 'C:\\tools\\cua-driver.exe',
      executionMode: 'act',
      deliveryPreference: 'foreground'
    })

    const nativeCalls: Array<{ strokes: Array<{ points: Array<{ x: number; y: number }> }> }> = []
    const winDriverCalls: Array<{ name: string; arguments: Record<string, unknown> }> = []
    const winProvider = buildCuaDriverToolProvider({
      config: () => cfg,
      dataDir: dir,
      sandbox,
      treeDiff: new CuaTreeDiffEngine(),
      platform: 'win32',
      foregroundTuckSettleMs: 0,
      win32Pointer: {
        drawStrokes: async (input) => {
          nativeCalls.push({ strokes: input.strokes })
          const segs = input.strokes.reduce((acc, s) => acc + Math.max(0, s.points.length - 1), 0)
          return {
            ok: true,
            strokesCompleted: input.strokes.length,
            segmentsCompleted: segs,
            eventsSent: segs * 10 + input.strokes.length * 3,
            foregroundPid: 5555,
            windowUnderStartPid: 5555,
            inputStructSize: 40,
            virtualScreen: { x: 0, y: 0, w: 1920, h: 1080 }
          }
        }
      },
      getClient: async () => ({
        callTool: async (input) => {
          winDriverCalls.push(input)
          if (input.name === 'get_desktop_state') {
            return {
              structuredContent: {
                screenshot_width: 1280,
                screenshot_height: 720,
                screenshot_original_width: 1920,
                screenshot_original_height: 1080
              },
              content: [{ type: 'image', data: ONE_BY_ONE_PNG_BASE64, mimeType: 'image/png' }]
            }
          }
          return { structuredContent: { ok: true }, content: [{ type: 'text', text: 'ok' }] }
        }
      })
    })

    const ctx = makeContext()
    await winProvider.tools.find((t) => t.name === 'cua_get_desktop_state')!.execute({}, ctx)

    // 1. Multi-stroke cua_draw_path on Windows uses Win32PointerDriver with physical 1920x1080 screen coords!
    const drawRes = await winProvider.tools.find((t) => t.name === 'cua_draw_path')!.execute({
      relative: true,
      strokes: [
        { label: '象身', close: true, points: [{ x: 400, y: 400 }, { x: 600, y: 400 }, { x: 500, y: 600 }] },
        { label: '象鼻', points: [{ x: 400, y: 500 }, { x: 300, y: 600 }] }
      ]
    }, ctx)
    expect(drawRes.isError).toBe(false)
    expect(drawRes.output).toMatchObject({
      ok: true,
      path: 'win32_sendinput',
      strokesCompleted: 2,
      segmentsCompleted: 4,
      verifiedScreenshot: true,
      inputStructSize: 40
    })
    expect(drawRes.images).toHaveLength(1)
    expect(nativeCalls).toHaveLength(1)
    // Verify physical 1920x1080 coordinates (500/1000 * 1920 = 960, 500/1000 * 1080 = 540 — NOT 1280x720!)
    expect(nativeCalls[0]!.strokes[1]!.points[0]).toEqual({ x: 768, y: 540 })
    // Zero cua-driver drag calls sent on Windows when native Win32PointerDriver succeeds!
    expect(winDriverCalls.filter((c) => c.name === 'drag')).toHaveLength(0)

    // 2. Desktop-scoped cua_drag on Windows ALSO routes through Win32PointerDriver!
    const dragRes = await winProvider.tools.find((t) => t.name === 'cua_drag')!.execute({
      from_x: 250,
      from_y: 500,
      to_x: 750,
      to_y: 500,
      relative: true
    }, ctx)
    expect(dragRes.isError).toBe(false)
    expect(dragRes.output).toMatchObject({ ok: true, path: 'win32_sendinput', strokesCompleted: 1, segmentsCompleted: 1 })
    expect(nativeCalls).toHaveLength(2)
    expect(nativeCalls[1]!.strokes[0]!.points).toEqual([{ x: 480, y: 540 }, { x: 1440, y: 540 }])
    expect(winDriverCalls.filter((c) => c.name === 'drag')).toHaveLength(0)

    // 3. macOS darwin keeps using cua-driver drag WITH post_action_wait='none'
    const macDriverCalls: Array<{ name: string; arguments: Record<string, unknown> }> = []
    const macProvider = buildCuaDriverToolProvider({
      config: () => cfg,
      dataDir: dir,
      sandbox,
      treeDiff: new CuaTreeDiffEngine(),
      platform: 'darwin',
      foregroundTuckSettleMs: 0,
      getClient: async () => ({
        callTool: async (input) => {
          macDriverCalls.push(input)
          if (input.name === 'get_desktop_state') {
            return {
              structuredContent: { screenshot_width: 1280, screenshot_height: 720, screenshot_original_width: 2560, screenshot_original_height: 1440 },
              content: [{ type: 'image', data: ONE_BY_ONE_PNG_BASE64, mimeType: 'image/png' }]
            }
          }
          return { structuredContent: { ok: true }, content: [{ type: 'text', text: 'ok' }] }
        }
      })
    })
    await macProvider.tools.find((t) => t.name === 'cua_get_desktop_state')!.execute({}, ctx)
    await macProvider.tools.find((t) => t.name === 'cua_draw_path')!.execute({
      relative: true,
      verify_screenshot: false,
      points: [{ x: 300, y: 400 }, { x: 500, y: 400 }]
    }, ctx)
    const macDrags = macDriverCalls.filter((c) => c.name === 'drag')
    expect(macDrags).toHaveLength(1)
    expect(macDrags[0]!.arguments.post_action_wait).toBe('none')
  })

  it('enforces exact Windows cua-driver.exe schemas (no session on launch/list_windows/bring_to_front, preserves session on zoom, flattens target), detects unchanged desktop frames, reuses open windows, and attaches structured recovery hints', async () => {
    // 1. Platform-exact Windows schema normalization prevents additionalProperties: false rejections across ALL Windows apps!
    expect(normalizeCuaDriverArgs('zoom', { pid: 123, window_id: 456, x1: 10, y1: 20, x2: 200, y2: 180, session: 'RailWise AI' }, 'foreground', 'win32')).toEqual({
      pid: 123,
      window_id: 456,
      x1: 10,
      y1: 20,
      x2: 200,
      y2: 180,
      session: 'RailWise AI'
    })
    expect(normalizeCuaDriverArgs('launch_app', { name: 'excel.exe', aumid: 'X!App', session: 'RailWise AI' }, 'foreground', 'win32')).toEqual({
      name: 'excel.exe',
      aumid: 'X!App'
    })
    expect(normalizeCuaDriverArgs('list_windows', { on_screen_only: true, session: 'RailWise AI' }, 'foreground', 'win32')).toEqual({
      on_screen_only: true
    })
    expect(normalizeCuaDriverArgs('bring_to_front', { pid: 123, window_id: 456, session: 'RailWise AI' }, 'foreground', 'win32')).toEqual({
      pid: 123,
      window_id: 456
    })
    expect(normalizeCuaDriverArgs('check_permissions', { prompt: false, probe_direct_capture: true, session: 'RailWise AI' }, 'foreground', 'win32')).toEqual({
      prompt: false
    })
    expect(normalizeCuaDriverArgs('click', { target: { kind: 'window', pid: 123, window_id: 456 }, x: 10, y: 20, post_action_wait: 'none' }, 'foreground', 'win32')).toEqual({
      pid: 123,
      window_id: 456,
      x: 10,
      y: 20,
      delivery_mode: 'foreground'
    })
    expect(normalizeCuaDriverArgs('move_cursor', { target: { kind: 'desktop' }, x: 50, y: 60, delivery_mode: 'foreground' }, 'foreground', 'win32')).toEqual({
      scope: 'desktop',
      x: 50,
      y: 60
    })

    const dir = mkdtempSync(join(tmpdir(), 'kun-cua-universal-win-'))
    tempDirs.push(dir)
    const sandbox = new CuaCodeSandboxManager()
    sandboxes.push(sandbox)
    const cfg = CuaDriverCapabilityConfig.parse({
      enabled: true,
      state: 'ready',
      executablePath: 'C:\\tools\\cua-driver.exe',
      executionMode: 'act',
      deliveryPreference: 'foreground'
    })

    const driverCalls: Array<{ name: string; arguments: Record<string, unknown> }> = []
    const provider = buildCuaDriverToolProvider({
      config: () => cfg,
      dataDir: dir,
      sandbox,
      treeDiff: new CuaTreeDiffEngine(),
      platform: 'win32',
      foregroundTuckSettleMs: 0,
      launchWindowPollIntervalMs: 1,
      getClient: async () => ({
        callTool: async (input) => {
          driverCalls.push(input)
          if (input.name === 'launch_app') {
            return { isError: true, content: [{ type: 'text', text: 'ShellExecuteEx failed: WeChat.exe not in PATH' }] }
          }
          if (input.name === 'list_windows') {
            return {
              structuredContent: {
                windows: [{ pid: 6100, window_id: 9100, app_name: 'WeChat.exe', title: '微信', bounds: { x: 100, y: 80, width: 1100, height: 760 } }]
              }
            }
          }
          if (input.name === 'get_desktop_state') {
            return {
              structuredContent: { screenshot_width: 1280, screenshot_height: 720, screenshot_original_width: 1920, screenshot_original_height: 1080 },
              content: [
                { type: 'text', text: 'desktop 1280x720' },
                { type: 'image', data: ONE_BY_ONE_PNG_BASE64, mimeType: 'image/png' }
              ]
            }
          }
          if (input.name === 'get_window_state') {
            return {
              structuredContent: {
                pid: 6100,
                window_id: 9100,
                snapshot_id: 'snap-win-1',
                tree_markdown: '[1] TextField "搜索框"'
              }
            }
          }
          if (input.name === 'type_text') {
            return { isError: true, content: [{ type: 'text', text: 'foreground focus lost during typing' }] }
          }
          return { structuredContent: { ok: true }, content: [{ type: 'text', text: 'ok' }] }
        }
      })
    })

    const ctx = makeContext()
    // 2. cua_set_value and cua_set_window_frame are now advertised in foreground mode for universal escalation!
    expect(provider.tools.find((t) => t.name === 'cua_set_value')!.shouldAdvertise?.(ctx)).toBe(true)
    expect(provider.tools.find((t) => t.name === 'cua_set_window_frame')!.shouldAdvertise?.(ctx)).toBe(true)

    // 3. launch_app("微信") fails PATH lookup -> automatically finds & fronts already-open 微信 window (zero session arg on Windows!)
    const launchRes = await provider.tools.find((t) => t.name === 'cua_launch_app')!.execute({ name: '微信' }, ctx)
    expect(launchRes.isError).toBe(false)
    expect(JSON.stringify(launchRes.output)).toContain('reused_existing_window')
    const winLaunchCalls = driverCalls.filter((c) => c.name === 'launch_app' || c.name === 'list_windows' || c.name === 'bring_to_front')
    expect(winLaunchCalls.length).toBeGreaterThanOrEqual(3)
    expect(winLaunchCalls.every((c) => !('session' in c.arguments))).toBe(true)

    // 4. Visual frame-diff tracker warns on unchanged desktop frames after acting tools (prevents blind stuck loops!)
    const getDesktop = provider.tools.find((t) => t.name === 'cua_get_desktop_state')!
    const click = provider.tools.find((t) => t.name === 'cua_click')!
    const d1 = await getDesktop.execute({}, ctx)
    expect(JSON.stringify(d1.output)).not.toContain('[CUA Visual Diff Alert]')
    await click.execute({ x: 500, y: 500, relative: true }, ctx)
    const d2 = await getDesktop.execute({}, ctx)
    expect(JSON.stringify(d2.output)).toContain('[CUA Visual Diff Alert]')
    await click.execute({ x: 500, y: 500, relative: true }, ctx)
    const d3 = await getDesktop.execute({}, ctx)
    expect(JSON.stringify(d3.output)).toContain('已连续 2 次操作')

    // 5. Failed type_text automatically attaches Chinese-IME / clipboard / UIA recoveryHints!
    const typeRes = await provider.tools.find((t) => t.name === 'cua_type_text')!.execute({ text: '你好世界' }, ctx)
    expect(typeRes.isError).toBe(true)
    expect(JSON.stringify(typeRes.output)).toContain('cua_set_value')
    expect(JSON.stringify(typeRes.output)).toContain('cua_clipboard_write')

    // 6. cua_set_value with element_token (omitting pid) automatically injects cached pid for Windows set_value.rs!
    const getWin = provider.tools.find((t) => t.name === 'cua_get_window_state')!
    const setValue = provider.tools.find((t) => t.name === 'cua_set_value')!
    await getWin.execute({ pid: 6100, window_id: 9100, include_screenshot: false }, ctx)
    const setValRes = await setValue.execute({ element_token: 'snap-win-1:1', value: '宁波阳光采购' }, ctx)
    expect(setValRes.isError).toBe(false)
    const setValCall = driverCalls.find((c) => c.name === 'set_value')
    expect(setValCall?.arguments).toMatchObject({ pid: 6100, element_token: 'snap-win-1:1', value: '宁波阳光采购' })
    expect(setValCall?.arguments).not.toHaveProperty('window_id')

    // 7. cua_scroll without x/y on Windows desktop scope auto-fills numeric (x, y) so Windows scroll.rs never fails with "Missing required integer field pid."
    const scroll = provider.tools.find((t) => t.name === 'cua_scroll')!
    const scrollRes = await scroll.execute({ direction: 'down', amount: 4 }, ctx)
    expect(scrollRes.isError).toBe(false)
    const scrollCall = driverCalls.find((c) => c.name === 'scroll')
    expect(scrollCall?.arguments).toMatchObject({ scope: 'desktop', direction: 'down', amount: 4 })
    expect(typeof scrollCall?.arguments.x).toBe('number')
    expect(typeof scrollCall?.arguments.y).toBe('number')

    // 8. W3C / alias key names (ArrowUp, ArrowLeft, Page_Down, Control) are normalized to Windows keyboard.rs canonical names!
    expect(normalizeCuaDriverArgs('press_key', { key: 'ArrowUp', modifiers: ['Control'] }, 'foreground', 'win32')).toEqual({
      scope: 'desktop',
      key: 'up',
      modifiers: ['ctrl']
    })
    expect(normalizeCuaDriverArgs('hotkey', { keys: ['Control', 'Shift', 'Page_Down'] }, 'foreground', 'win32')).toEqual({
      scope: 'desktop',
      keys: ['ctrl', 'shift', 'pagedown']
    })
    expect(normalizeCuaDriverArgs('press_key', { key: 'Esc' }, 'foreground', 'win32')).toEqual({
      scope: 'desktop',
      key: 'escape'
    })
  })

  it('detects pixel-level broken strokes (single-dot drag drop) vs real rendered strokes via computePngPixelDiff', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kun-cua-png-diff-'))
    tempDirs.push(dir)
    const sandbox = new CuaCodeSandboxManager()
    sandboxes.push(sandbox)

    const crcTable = new Uint32Array(256)
    for (let n = 0; n < 256; n += 1) {
      let c = n
      for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
      crcTable[n] = c >>> 0
    }
    const pngChunk = (type: string, data: Buffer): Buffer => {
      const len = Buffer.alloc(4)
      len.writeUInt32BE(data.length, 0)
      const typeBuf = Buffer.from(type, 'ascii')
      let crc = 0xffffffff
      for (const b of Buffer.concat([typeBuf, data])) {
        crc = crcTable[(crc ^ b) & 0xff]! ^ (crc >>> 8)
      }
      const crcBuf = Buffer.alloc(4)
      crcBuf.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 0)
      return Buffer.concat([len, typeBuf, data, crcBuf])
    }
    const makeRgbPng = (w: number, h: number, paint: (x: number, y: number) => [number, number, number]): Buffer => {
      const ihdr = Buffer.alloc(13)
      ihdr.writeUInt32BE(w, 0)
      ihdr.writeUInt32BE(h, 4)
      ihdr[8] = 8 // bit depth
      ihdr[9] = 2 // RGB
      const raw = Buffer.alloc(h * (1 + w * 3))
      for (let y = 0; y < h; y += 1) {
        const row = y * (1 + w * 3)
        raw[row] = 0
        for (let x = 0; x < w; x += 1) {
          const [r, g, b] = paint(x, y)
          raw[row + 1 + x * 3] = r
          raw[row + 1 + x * 3 + 1] = g
          raw[row + 1 + x * 3 + 2] = b
        }
      }
      return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        pngChunk('IHDR', ihdr),
        pngChunk('IDAT', deflateSync(raw)),
        pngChunk('IEND', Buffer.alloc(0))
      ])
    }

    const whitePng = makeRgbPng(80, 80, () => [255, 255, 255])
    const oneDotPng = makeRgbPng(80, 80, (x, y) => (x === 30 && y === 30 ? [0, 0, 0] : [255, 255, 255]))
    const fullStrokePng = makeRgbPng(80, 80, (x, y) =>
      ((y === 30 && x >= 10 && x <= 70) || (x === 70 && y >= 10 && y <= 65)) ? [0, 0, 0] : [255, 255, 255]
    )

    const pWhite = join(dir, 'white.png')
    const pDot = join(dir, 'dot.png')
    const pStroke = join(dir, 'stroke.png')
    writeFileSync(pWhite, whitePng)
    writeFileSync(pDot, oneDotPng)
    writeFileSync(pStroke, fullStrokePng)

    const diffSame = computePngPixelDiff(pWhite, pWhite)
    expect(diffSame?.changedPixels).toBe(0)
    const diffDot = computePngPixelDiff(pWhite, pDot)
    expect(diffDot).toMatchObject({ changedPixels: 1, changedBounds: { x: 30, y: 30, width: 1, height: 1 } })
    const diffStroke = computePngPixelDiff(pWhite, pStroke)
    expect(diffStroke?.changedPixels).toBeGreaterThanOrEqual(100)
    expect(diffStroke?.changedBounds).toMatchObject({ x: 10, y: 10, width: 61, height: 56 })

    const frames = [whitePng, oneDotPng, fullStrokePng]
    let frameIdx = 0
    const cfg = CuaDriverCapabilityConfig.parse({
      enabled: true,
      state: 'ready',
      executablePath: 'C:\\tools\\cua-driver.exe',
      executionMode: 'act',
      deliveryPreference: 'foreground'
    })
    const provider = buildCuaDriverToolProvider({
      config: () => cfg,
      dataDir: dir,
      sandbox,
      treeDiff: new CuaTreeDiffEngine(),
      platform: 'win32',
      foregroundTuckSettleMs: 0,
      win32Pointer: {
        drawStrokes: async () => ({
          ok: true,
          strokesCompleted: 1,
          segmentsCompleted: 2,
          eventsSent: 24,
          inputStructSize: 40
        })
      },
      getClient: async () => ({
        callTool: async (input) => {
          if (input.name === 'get_desktop_state') {
            const buf = frames[Math.min(frameIdx++, frames.length - 1)]!
            return {
              structuredContent: { screenshot_width: 80, screenshot_height: 80, screenshot_original_width: 1920, screenshot_original_height: 1080 },
              content: [{ type: 'image', data: buf.toString('base64'), mimeType: 'image/png' }]
            }
          }
          return { structuredContent: { ok: true }, content: [{ type: 'text', text: 'ok' }] }
        }
      })
    })

    const ctx = makeContext()
    const getDesktop = provider.tools.find((t) => t.name === 'cua_get_desktop_state')!
    const drawPath = provider.tools.find((t) => t.name === 'cua_draw_path')!

    // Initial blank desktop frame
    await getDesktop.execute({}, ctx)
    // First draw only leaves 1 dot -> MUST warn about broken/micro stroke instead of silently praising ok: true!
    const dotRes = await drawPath.execute({
      relative: true,
      points: [{ x: 200, y: 300 }, { x: 700, y: 600 }]
    }, ctx)
    expect(dotRes.isError).toBe(false)
    expect(dotRes.output).toMatchObject({
      ok: true,
      pixelDiff: { changedPixels: 1, changedBounds: { x: 30, y: 30, width: 1, height: 1 } }
    })
    expect(JSON.stringify(dotRes.output)).toContain('微弱/疑似断裂变化')

    // Second draw renders real full L-stroke -> passes cleanly without broken-stroke alert!
    const strokeRes = await drawPath.execute({
      relative: true,
      points: [{ x: 200, y: 300 }, { x: 700, y: 300 }, { x: 700, y: 700 }]
    }, ctx)
    expect(strokeRes.isError).toBe(false)
    expect(JSON.stringify(strokeRes.output)).not.toContain('微弱/疑似断裂变化')
  })

  it('uses fast live get_screen_size + list_windows probes for cua_check_permissions on Windows instead of stalling on 30s driver check_permissions', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kun-cua-perm-'))
    tempDirs.push(dir)
    const sandbox = new CuaCodeSandboxManager()
    sandboxes.push(sandbox)
    const cfg = CuaDriverCapabilityConfig.parse({
      enabled: true,
      state: 'ready',
      executablePath: 'C:\\tools\\cua-driver.exe',
      executionMode: 'act',
      deliveryPreference: 'foreground'
    })
    const calledMethods: string[] = []
    let failProbe = false
    const provider = buildCuaDriverToolProvider({
      config: () => cfg,
      dataDir: dir,
      sandbox,
      treeDiff: new CuaTreeDiffEngine(),
      platform: 'win32',
      foregroundTuckSettleMs: 0,
      getClient: async () => ({
        callTool: async (input) => {
          calledMethods.push(input.name)
          if (failProbe && input.name === 'list_windows') {
            return { isError: true, content: [{ type: 'text', text: 'desktop_locked' }] }
          }
          if (input.name === 'get_screen_size') {
            return { structuredContent: { width: 1920, height: 1080 }, content: [{ type: 'text', text: '1920x1080' }] }
          }
          if (input.name === 'list_windows') {
            return {
              structuredContent: { windows: [{ pid: 42, window_id: 1001, title: 'Notepad' }] },
              content: [{ type: 'text', text: '1 window' }]
            }
          }
          throw new Error(`Unexpected slow driver call: ${input.name}`)
        }
      })
    })
    const ctx = makeContext()
    const checkPerm = provider.tools.find((t) => t.name === 'cua_check_permissions')!

    const okRes = await checkPerm.execute({ prompt: false }, ctx)
    expect(okRes.isError).toBe(false)
    expect(calledMethods).toEqual(['get_screen_size', 'list_windows'])
    expect(okRes.output).toMatchObject({
      structuredContent: {
        platform: 'win32',
        accessibility: true,
        screen_recording: true,
        visible_windows: 1,
        fast_probe: true
      }
    })

    // Must never mask real driver failures!
    failProbe = true
    const errRes = await checkPerm.execute({ prompt: false }, ctx)
    expect(errRes.isError).toBe(true)
  })

  it('auto-captures window screenshot in the same session when Windows cua_zoom reports missing screenshot context', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kun-cua-zoom-'))
    tempDirs.push(dir)
    const sandbox = new CuaCodeSandboxManager()
    sandboxes.push(sandbox)
    const cfg = CuaDriverCapabilityConfig.parse({
      enabled: true,
      state: 'ready',
      executablePath: 'C:\\tools\\cua-driver.exe',
      executionMode: 'act',
      deliveryPreference: 'foreground'
    })
    const calls: Array<{ name: string; arguments: Record<string, unknown> }> = []
    let hasWindowShot = false
    const provider = buildCuaDriverToolProvider({
      config: () => cfg,
      dataDir: dir,
      sandbox,
      treeDiff: new CuaTreeDiffEngine(),
      platform: 'win32',
      foregroundTuckSettleMs: 0,
      getClient: async () => ({
        callTool: async (input) => {
          calls.push(input)
          if (input.name === 'get_window_state') {
            hasWindowShot = input.arguments.session === 'RailWise AI' && input.arguments.include_screenshot === true
            return {
              content: [{ type: 'image', data: ONE_BY_ONE_PNG_BASE64, mimeType: 'image/png' }],
              structuredContent: { ok: true }
            }
          }
          if (input.name === 'zoom') {
            if (!hasWindowShot || input.arguments.session !== 'RailWise AI') {
              return {
                isError: true,
                content: [{ type: 'text', text: 'No screenshot of window 456 in this session: it has not been read yet.' }]
              }
            }
            return {
              content: [
                { type: 'image', data: ONE_BY_ONE_PNG_BASE64, mimeType: 'image/png' },
                { type: 'text', text: 'Zoomed region captured at native resolution.' }
              ]
            }
          }
          return { content: [{ type: 'text', text: 'ok' }] }
        }
      })
    })
    const ctx = makeContext()
    const zoomTool = provider.tools.find((t) => t.name === 'cua_zoom')!
    const res = await zoomTool.execute({ pid: 123, window_id: 456, x1: 10, y1: 10, x2: 200, y2: 180 }, ctx)
    expect(res.isError).toBe(false)
    expect(res.images?.length).toBeGreaterThan(0)
    const zoomFlow = calls.filter((c) => c.name !== 'list_windows')
    expect(zoomFlow.map((c) => c.name)).toEqual(['zoom', 'get_window_state', 'zoom'])
    expect(zoomFlow[0]!.arguments.session).toBe('RailWise AI')
    expect(zoomFlow[1]!.arguments.session).toBe('RailWise AI')
    expect(zoomFlow[2]!.arguments.session).toBe('RailWise AI')
  })

  it('maintains full macOS parity: 2x Retina logical DIP coords for cursor/scroll, macOS app/browser safeSpawn fallback, cmd/option keys, and foreground_unavailable auto-heal', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kun-cua-macos-parity-'))
    tempDirs.push(dir)
    const sandbox = new CuaCodeSandboxManager()
    sandboxes.push(sandbox)
    const cfg = CuaDriverCapabilityConfig.parse({
      enabled: true,
      state: 'ready',
      executablePath: '/Users/test/.workwise/tools/cua-driver/cua-driver',
      executionMode: 'act',
      deliveryPreference: 'foreground'
    })

    // 1. macOS modifier key normalization
    expect(normalizeCuaKeyName('command', 'darwin')).toBe('cmd')
    expect(normalizeCuaKeyName('super', 'darwin')).toBe('cmd')
    expect(normalizeCuaKeyName('win', 'darwin')).toBe('cmd')
    expect(normalizeCuaKeyName('opt', 'darwin')).toBe('option')
    expect(normalizeCuaKeyName('cmd', 'win32')).toBe('win')
    expect(normalizeCuaKeyName('opt', 'win32')).toBe('alt')

    // 2. macOS app & browser alias resolution (including Freeform for 画板, TextEdit for 记事本, and browser URL safeSpawn)
    expect(resolveCrossPlatformAppLaunch({ name: '画板' }, 'darwin')).toMatchObject({
      displayName: '无边记',
      primaryArgs: { bundle_id: 'com.apple.freeform' },
      fallbackArgs: { bundle_id: 'com.apple.Preview' },
      safeSpawn: { command: '/usr/bin/open', args: ['-b', 'com.apple.freeform'] }
    })
    expect(resolveCrossPlatformAppLaunch({ name: '记事本' }, 'darwin')).toMatchObject({
      displayName: '文本编辑',
      primaryArgs: { bundle_id: 'com.apple.TextEdit' }
    })
    const macBrowserPlan = resolveCrossPlatformAppLaunch({ name: '谷歌浏览器', urls: ['https://play2048.co/'] }, 'darwin')
    expect(macBrowserPlan).toMatchObject({
      displayName: 'Google Chrome',
      primaryArgs: { bundle_id: 'com.google.Chrome', urls: ['https://play2048.co/'] },
      fallbackArgs: { bundle_id: 'com.apple.Safari', urls: ['https://play2048.co/'] }
    })
    expect(macBrowserPlan?.safeSpawn?.command).toBe('/usr/bin/open')
    expect(macBrowserPlan?.safeSpawn?.args).toContain('https://play2048.co/')

    // 3. Real macOS Retina 2x desktop state (1920x1080 pts @ 2x -> 3840x2160 original pixels, 1280x720 delivered)
    const calls: Array<{ name: string; arguments: Record<string, unknown> }> = []
    const activities: CuaActivitySnapshot[] = []
    const spawned: Array<{ command: string; args: string[] }> = []
    let pressAttempts = 0
    const provider = buildCuaDriverToolProvider({
      config: () => cfg,
      dataDir: dir,
      sandbox,
      treeDiff: new CuaTreeDiffEngine(),
      platform: 'darwin',
      foregroundTuckSettleMs: 0,
      launchWindowPollIntervalMs: 0,
      onActivity: (snap) => { activities.push(snap) },
      spawnSafeApp: async (command, args) => { spawned.push({ command, args }) },
      getClient: async () => ({
        callTool: async (input) => {
          calls.push(input)
          if (input.name === 'launch_app') {
            return { isError: true, content: [{ type: 'text', text: 'launch_app failed on test stub' }] }
          }
          if (input.name === 'list_windows') {
            return {
              structuredContent: {
                windows: [
                  { pid: 4444, window_id: 901, app_name: 'Google Chrome', title: '2048', bounds: { x: 160, y: 90, width: 1600, height: 900 } }
                ]
              },
              content: [{ type: 'text', text: 'Found 1 window(s).' }]
            }
          }
          if (input.name === 'get_desktop_state') {
            return {
              structuredContent: {
                platform: 'macos',
                scale_factor: 2,
                screen_width: 1920,
                screen_height: 1080,
                screenshot_width: 1280,
                screenshot_height: 720,
                screenshot_original_width: 3840,
                screenshot_original_height: 2160
              },
              content: [
                { type: 'image', data: ONE_BY_ONE_PNG_BASE64, mimeType: 'image/png' },
                { type: 'text', text: 'desktop screenshot 1280x720 px (screen 1920x1080 pts @ 2x)' }
              ]
            }
          }
          if (input.name === 'press_key') {
            pressAttempts += 1
            if (pressAttempts === 1) {
              return { isError: true, content: [{ type: 'text', text: 'foreground_unavailable: target window was not frontmost' }] }
            }
            return { content: [{ type: 'text', text: 'key pressed' }] }
          }
          return { content: [{ type: 'text', text: 'ok' }] }
        }
      })
    })
    const ctx = makeContext()
    const launch = provider.tools.find((t) => t.name === 'cua_launch_app')!
    const getDesktop = provider.tools.find((t) => t.name === 'cua_get_desktop_state')!
    const click = provider.tools.find((t) => t.name === 'cua_click')!
    const scroll = provider.tools.find((t) => t.name === 'cua_scroll')!
    const pressKey = provider.tools.find((t) => t.name === 'cua_press_key')!

    // Launch falls back cleanly to macOS `/usr/bin/open -b ... <url>` and activates window
    const launchRes = await launch.execute({ name: 'chrome', urls: ['https://play2048.co/'] }, ctx)
    expect(launchRes.isError).toBe(false)
    expect(spawned).toHaveLength(1)
    expect(spawned[0]!.command).toBe('/usr/bin/open')
    expect(spawned[0]!.args).toContain('https://play2048.co/')

    // Capture Retina 2x desktop state
    const deskRes = await getDesktop.execute({}, ctx)
    expect(deskRes.isError).toBe(false)
    const deskText = JSON.stringify(deskRes.output)
    expect(deskText).toContain('screen=1920x1080')

    // Relative click at (500, 500) -> delivered (640, 360) for driver, AND 1x logical DIP (960, 540) for macOS CUA cursor & HUD!
    const clickRes = await click.execute({ x: 500, y: 500, relative: true }, ctx)
    expect(clickRes.isError).toBe(false)
    const clickCall = calls.find((c) => c.name === 'click')!
    expect(clickCall.arguments.x).toBe(640)
    expect(clickCall.arguments.y).toBe(360)
    const clickActivity = activities.find((a) => a.actionKind === 'click')
    expect(clickActivity?.actionPoint).toEqual({ x: 960, y: 540 })

    // Scroll without x/y uses 1x logical window center (960, 540) -> delivered (640, 360), NOT half-scaled (320, 180)!
    const scrollRes = await scroll.execute({ direction: 'down' }, ctx)
    expect(scrollRes.isError).toBe(false)
    const scrollCall = calls.find((c) => c.name === 'scroll')!
    expect(scrollCall.arguments.x).toBe(640)
    expect(scrollCall.arguments.y).toBe(360)

    // macOS foreground_unavailable auto-heals via bring_to_front + single retry!
    const keyRes = await pressKey.execute({ key: 'ArrowLeft' }, ctx)
    expect(keyRes.isError).toBe(false)
    expect(pressAttempts).toBe(2)
    expect(calls.some((c) => c.name === 'bring_to_front' && c.arguments.pid === 4444 && c.arguments.window_id === 901)).toBe(true)
  })

  it('excludes HUD pill, system bars, and floating CUA cursor badge from pixelDiff so blank-canvas drawings never falsely report screenChanged: true, and keeps window-scoped run_steps free of scope: desktop', async () => {
    // 1. Window-scoped run_steps must NEVER inject or retain scope: 'desktop' on inner steps
    const normalizedBatch = normalizeCuaDriverArgs(
      'run_steps',
      {
        pid: 59034,
        window_id: 5732,
        steps: [
          { tool: 'click', args: { x: 100, y: 200 } },
          { tool: 'click', args: { x: 150, y: 250, scope: 'desktop' } }
        ]
      },
      'foreground',
      'darwin'
    )
    const steps = normalizedBatch.steps as Array<{ tool: string; args: Record<string, unknown> }>
    expect(steps[0]!.args.scope).toBeUndefined()
    expect(steps[1]!.args.scope).toBeUndefined()
    expect(steps[0]!.args.delivery_mode).toBe('foreground')

    // 2. computePngPixelDiff masks HUD pill, menu bar, dock, and cursor badge so blank canvas reports 0 stroke pixels
    const dir = mkdtempSync(join(tmpdir(), 'kun-cua-hud-mask-'))
    tempDirs.push(dir)
    const crcTable = new Uint32Array(256)
    for (let n = 0; n < 256; n += 1) {
      let c = n
      for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
      crcTable[n] = c >>> 0
    }
    const pngChunk = (type: string, data: Buffer): Buffer => {
      const len = Buffer.alloc(4)
      len.writeUInt32BE(data.length, 0)
      const typeBuf = Buffer.from(type, 'ascii')
      let crc = 0xffffffff
      for (const b of Buffer.concat([typeBuf, data])) {
        crc = crcTable[(crc ^ b) & 0xff]! ^ (crc >>> 8)
      }
      const crcBuf = Buffer.alloc(4)
      crcBuf.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 0)
      return Buffer.concat([len, typeBuf, data, crcBuf])
    }
    const makeRgbPng = (w: number, h: number, paint: (x: number, y: number) => [number, number, number]): Buffer => {
      const ihdr = Buffer.alloc(13)
      ihdr.writeUInt32BE(w, 0)
      ihdr.writeUInt32BE(h, 4)
      ihdr[8] = 8
      ihdr[9] = 2
      const raw = Buffer.alloc(h * (1 + w * 3))
      for (let y = 0; y < h; y += 1) {
        const row = y * (1 + w * 3)
        raw[row] = 0
        for (let x = 0; x < w; x += 1) {
          const [r, g, b] = paint(x, y)
          raw[row + 1 + x * 3] = r
          raw[row + 1 + x * 3 + 1] = g
          raw[row + 1 + x * 3 + 2] = b
        }
      }
      return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        pngChunk('IHDR', ihdr),
        pngChunk('IDAT', deflateSync(raw)),
        pngChunk('IEND', Buffer.alloc(0))
      ])
    }

    const w = 400
    const h = 240
    const pBefore = join(dir, 'before.png')
    const pAfterHudAndBadgeOnly = join(dir, 'after-hud-badge-only.png')
    const pAfterRealInk = join(dir, 'after-real-ink.png')
    writeFileSync(pBefore, makeRgbPng(w, h, () => [255, 255, 255]))
    // Only top-center HUD pill + bottom dock + floating cursor badge at (220, 140) changed — canvas stayed blank!
    writeFileSync(
      pAfterHudAndBadgeOnly,
      makeRgbPng(w, h, (x, y) => {
        if (y < 24 && x >= 120 && x <= 280) return [20, 25, 35] // HUD pill
        if (y >= 224) return [180, 60, 40] // Dock
        if (x >= 222 && x <= 270 && y >= 142 && y <= 165) return [15, 23, 42] // Cursor badge
        return [255, 255, 255]
      })
    )
    // Genuine ink stroke drawn across (60..160, 90..110)
    writeFileSync(
      pAfterRealInk,
      makeRgbPng(w, h, (x, y) => {
        if (y >= 95 && y <= 98 && x >= 60 && x <= 160) return [0, 0, 0]
        return [255, 255, 255]
      })
    )

    // Without overlay masking, HUD + dock + badge looks like thousands of changed pixels!
    const rawDiff = computePngPixelDiff(pBefore, pAfterHudAndBadgeOnly)
    expect(rawDiff!.changedPixels).toBeGreaterThan(5000)

    // With excludeSystemOverlays + cursor badge excludeRect + stroke ROI -> 0 real stroke pixels!
    const maskedDiff = computePngPixelDiff(pBefore, pAfterHudAndBadgeOnly, 12, {
      excludeSystemOverlays: true,
      excludeRects: [{ x: 210, y: 130, width: 80, height: 48 }],
      roi: { x: 50, y: 80, width: 140, height: 60 }
    })
    expect(maskedDiff!.changedPixels).toBe(0)
    expect(maskedDiff!.roiChangedPixels).toBe(0)

    // Real stroke inside ROI still registers full ink pixels cleanly!
    const inkDiff = computePngPixelDiff(pBefore, pAfterRealInk, 12, {
      excludeSystemOverlays: true,
      excludeRects: [{ x: 210, y: 130, width: 80, height: 48 }],
      roi: { x: 50, y: 80, width: 140, height: 60 }
    })
    expect(inkDiff!.roiChangedPixels).toBeGreaterThanOrEqual(400)
  })
})
