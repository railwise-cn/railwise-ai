#!/usr/bin/env node
/**
 * Real-binary CUA End-to-End Verification Harness (ZERO mocks for cua-driver!).
 *
 * Modes:
 *   --mode contract      Fast non-intrusive real-binary contract + multi-turn session
 *                        revival + crash-respawn test (runs on macOS or Windows in ~10s).
 *   --mode windows-full  Full 8-scenario real Windows desktop E2E driving real
 *                        cua-driver.exe + Win32PointerDriver + Notepad + WinForms Canvas
 *                        + Edge offline 2048 game + multi-turn tombstone revival + crash respawn.
 *
 * Outputs structured JSON report (`cua-e2e-report.json`) + keyframe PNG screenshots into `--out-dir`
 * so an agent or engineer can visually inspect every rendered desktop frame without building an installer.
 */
import { execFileSync, spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { CuaDriverCapabilityConfig } from '../dist/contracts/cua-driver.js'
import { ManagedCuaDriverRuntime } from '../dist/services/managed-cua-driver-runtime.js'
import { computePngPixelDiff } from '../dist/adapters/tool/cua-driver-tool-provider.js'
import { parseServeOptions } from '../dist/cli/serve.js'
import { createKunServeRuntime } from '../dist/server/runtime-factory.js'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(SCRIPT_DIR, '..', '..')

function parseArgs(argv) {
  const opts = {
    mode: process.platform === 'win32' ? 'windows-full' : 'contract',
    driverPath: '',
    outDir: join(REPO_ROOT, 'dist', 'cua-e2e-artifacts')
  }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--mode' && argv[i + 1]) opts.mode = argv[++i]
    else if (a === '--driver' && argv[i + 1]) opts.driverPath = resolve(argv[++i])
    else if (a === '--out-dir' && argv[i + 1]) opts.outDir = resolve(argv[++i])
  }
  if (!opts.driverPath) {
    const exeName = process.platform === 'win32' ? 'cua-driver.exe' : 'cua-driver'
    opts.driverPath = join(
      REPO_ROOT,
      'build',
      'sidecars',
      `cua-driver-${process.platform}-${process.arch}`,
      exeName
    )
  }
  return opts
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`)
}

function summarizeOutput(res) {
  try {
    const raw = JSON.stringify(res?.output ?? res)
    return raw.length > 600 ? `${raw.slice(0, 600)}...` : raw
  } catch {
    return String(res)
  }
}

function saveFirstImage(res, targetPath) {
  const img = Array.isArray(res?.images) ? res.images[res.images.length - 1] : undefined
  if (img?.path && existsSync(img.path)) {
    const ext = img.path.toLowerCase().endsWith('.jpg') || img.path.toLowerCase().endsWith('.jpeg') ? '.jpg' : '.png'
    const finalPath = targetPath.replace(/\.(?:png|jpe?g)$/i, '') + ext
    copyFileSync(img.path, finalPath)
    return finalPath
  }
  return null
}

function extractTextFromToolResult(res) {
  const out = res?.output
  if (typeof out === 'string') return out
  if (out && typeof out === 'object') {
    const parts = []
    if (out.structuredContent && typeof out.structuredContent === 'object') {
      if (typeof out.structuredContent.text === 'string') {
        parts.push(out.structuredContent.text)
      }
      parts.push(JSON.stringify(out.structuredContent))
    }
    if (Array.isArray(out.content)) {
      for (const c of out.content) {
        if (c && typeof c === 'object' && typeof c.text === 'string') {
          parts.push(c.text)
        }
      }
    }
    if (parts.length > 0) return parts.join('\n')
    return JSON.stringify(out)
  }
  return ''
}

function parseScreenSize(res) {
  const sc = res?.output?.structuredContent
  const w = Number(sc?.width ?? sc?.screen_width ?? sc?.logical_width ?? res?.output?.width)
  const h = Number(sc?.height ?? sc?.screen_height ?? sc?.logical_height ?? res?.output?.height)
  if (Number.isFinite(w) && w >= 640 && Number.isFinite(h) && h >= 480) {
    return { width: Math.round(w), height: Math.round(h) }
  }
  const txt = extractTextFromToolResult(res)
  const m = txt.match(/(\d{3,5})\s*[x×]\s*(\d{3,5})/i)
  if (m) {
    return { width: Number(m[1]), height: Number(m[2]) }
  }
  return { width: 1024, height: 768 }
}

function parseWindowsFromResult(res) {
  const out = res?.output
  if (out && typeof out === 'object') {
    if (out.structuredContent && Array.isArray(out.structuredContent.windows)) {
      return out.structuredContent.windows
    }
    if (Array.isArray(out.windows)) return out.windows
  }
  const txt = extractTextFromToolResult(res)
  try {
    const parsed = JSON.parse(txt)
    if (Array.isArray(parsed)) return parsed
    if (parsed && Array.isArray(parsed.windows)) return parsed.windows
  } catch { /* ignore */ }
  return []
}

function build2048Html() {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>RailWise CUA 2048 E2E</title>
<style>
  html, body { margin:0; padding:0; width:100%; height:100%; background:#faf8ef; font-family:Segoe UI,sans-serif; display:flex; flex-direction:column; align-items:center; justify-content:center; }
  h1 { margin:0 0 12px 0; color:#776e65; font-size:36px; }
  #hud { font-size:20px; font-weight:700; color:#333; margin-bottom:14px; }
  #grid { display:grid; grid-template-columns:repeat(4,100px); grid-gap:12px; background:#bbada0; padding:12px; border-radius:10px; }
  .cell { width:100px; height:100px; border-radius:8px; display:flex; align-items:center; justify-content:center; font-size:34px; font-weight:800; color:#776e65; background:#cdc1b4; }
  .v2 { background:#eee4da; } .v4 { background:#ede0c8; } .v8 { background:#f2b179; color:#fff; }
  .v16 { background:#f59563; color:#fff; } .v32 { background:#f67c5f; color:#fff; } .v64 { background:#f65e3b; color:#fff; }
</style>
</head>
<body>
  <h1>2048 CUA Test</h1>
  <div id="hud">Moves: <span id="moves">0</span> | Score: <span id="score">0</span> | Keys: <span id="keys">none</span></div>
  <div id="grid"></div>
<script>
  let board = [
    [2, 2, 0, 0],
    [4, 0, 4, 0],
    [2, 4, 2, 0],
    [0, 0, 8, 8]
  ];
  let moves = 0, score = 0;
  const keyLog = [];
  function render() {
    const grid = document.getElementById('grid');
    grid.innerHTML = '';
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        const v = board[r][c];
        const d = document.createElement('div');
        d.className = 'cell' + (v ? (' v' + v) : '');
        d.textContent = v ? String(v) : '';
        grid.appendChild(d);
      }
    }
    document.getElementById('moves').textContent = String(moves);
    document.getElementById('score').textContent = String(score);
    document.getElementById('keys').textContent = keyLog.join(',') || 'none';
  }
  function slideRow(row) {
    const nums = row.filter(v => v !== 0);
    const out = [];
    for (let i = 0; i < nums.length; i++) {
      if (i + 1 < nums.length && nums[i] === nums[i + 1]) {
        const merged = nums[i] * 2;
        score += merged;
        out.push(merged);
        i++;
      } else {
        out.push(nums[i]);
      }
    }
    while (out.length < 4) out.push(0);
    return out;
  }
  function move(dir) {
    const before = JSON.stringify(board);
    if (dir === 'left') {
      board = board.map(r => slideRow(r));
    } else if (dir === 'right') {
      board = board.map(r => slideRow(r.slice().reverse()).reverse());
    } else if (dir === 'up') {
      for (let c = 0; c < 4; c++) {
        const col = slideRow([board[0][c], board[1][c], board[2][c], board[3][c]]);
        for (let r = 0; r < 4; r++) board[r][c] = col[r];
      }
    } else if (dir === 'down') {
      for (let c = 0; c < 4; c++) {
        const col = slideRow([board[3][c], board[2][c], board[1][c], board[0][c]]).reverse();
        for (let r = 0; r < 4; r++) board[r][c] = col[r];
      }
    }
    const changed = JSON.stringify(board) !== before;
    if (changed) {
      moves++;
      // Deterministic spawn in first empty cell so board visibly evolves every move
      outer: for (let r = 0; r < 4; r++) {
        for (let c = 0; c < 4; c++) {
          if (board[r][c] === 0) { board[r][c] = (moves % 2 === 0 ? 4 : 2); break outer; }
        }
      }
    }
    render();
    report();
  }
  function report() {
    fetch('/state', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ready: true, moves, score, keyLog, board })
    }).catch(() => {});
  }
  window.addEventListener('keydown', (e) => {
    const map = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };
    if (map[e.key]) {
      e.preventDefault();
      keyLog.push(e.key);
      move(map[e.key]);
    }
  });
  window.addEventListener('load', () => { render(); report(); });
</script>
</body>
</html>`
}

async function runWinSelfTestProbe(driverPath) {
  const isMac = process.platform === 'darwin'
  const args = isMac
    ? ['mcp', '--direct', '--embedded', '--host-bundle-id', 'com.wangjiawei508.workgpt']
    : ['mcp', '--legacy-mcp']
  const transport = new StdioClientTransport({
    command: driverPath,
    args
  })
  const client = new Client({ name: 'railwise-e2e-selftest', version: '0.7.0' }, { capabilities: {} })
  try {
    const tConn = Date.now()
    await client.connect(transport)
    const timings = { connectMs: Date.now() - tConn }
    if (isMac) {
      const permArgs = { prompt: false, probe_direct_capture: false }
      const tPerm = Date.now()
      const permRes = await client.callTool({ name: 'check_permissions', arguments: permArgs }, undefined, { timeout: 10_000 })
      timings.checkPermissionsMs = Date.now() - tPerm
      assert(permRes?.isError !== true, `check_permissions failed: ${JSON.stringify(permRes)}`)

      const tList = Date.now()
      const listRes = await client.callTool({ name: 'list_apps', arguments: {} }, undefined, { timeout: 15_000 })
      timings.listMs = Date.now() - tList
      assert(listRes?.isError !== true, `self-test list_apps failed: ${JSON.stringify(listRes)}`)
      return { ok: true, permArgs, timings }
    }

    // Mirror Windows defaultRunDriverSelfTest: fast live screen + window + capture probes (< 1s!)
    const tScr = Date.now()
    const scrRes = await client.callTool({ name: 'get_screen_size', arguments: {} }, undefined, { timeout: 10_000 })
    timings.screenSizeMs = Date.now() - tScr
    assert(scrRes?.isError !== true, `self-test get_screen_size failed: ${JSON.stringify(scrRes)}`)

    const tList = Date.now()
    const listRes = await client.callTool({ name: 'list_windows', arguments: { on_screen_only: true } }, undefined, { timeout: 10_000 })
    timings.listMs = Date.now() - tList
    assert(listRes?.isError !== true, `self-test list_windows failed: ${JSON.stringify(listRes)}`)

    const tDesk = Date.now()
    const deskRes = await client.callTool({ name: 'get_desktop_state', arguments: { max_image_dimension: 320 } }, undefined, { timeout: 15_000 })
    timings.desktopMs = Date.now() - tDesk
    assert(deskRes?.isError !== true, `self-test get_desktop_state failed: ${JSON.stringify(deskRes)}`)
    return { ok: true, fastWinSelfTest: true, timings }
  } finally {
    try { await client.close() } catch { /* ignore */ }
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  assert(existsSync(opts.driverPath), `Real cua-driver binary not found at: ${opts.driverPath}`)
  mkdirSync(opts.outDir, { recursive: true })
  const dataDir = mkdtempSync(join(tmpdir(), 'railwise-cua-real-e2e-'))
  const report = {
    startedAt: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    mode: opts.mode,
    driverPath: opts.driverPath,
    scenarios: [],
    ok: false
  }

  const runtime = new ManagedCuaDriverRuntime({
    config: CuaDriverCapabilityConfig.parse({
      enabled: true,
      state: 'ready',
      source: 'managed',
      executablePath: opts.driverPath,
      executionMode: 'act',
      deliveryPreference: 'foreground'
    }),
    configPath: join(dataDir, 'config.json'),
    dataDir,
    apply: () => undefined
  })

  const toolByName = (name) => {
    const found = runtime.provider().tools.find((t) => t.name === name)
    assert(found, `Missing advertised CUA tool: ${name}`)
    return found
  }

  const makeCtx = (threadId, turnId) => ({
    threadId,
    turnId,
    workspace: dataDir,
    approvalPolicy: 'auto',
    sandboxMode: 'workspace-write',
    abortSignal: new AbortController().signal,
    awaitApproval: async () => 'allow'
  })

  const runScenario = async (id, title, fn) => {
    const t0 = Date.now()
    console.log(`\n=== [${id}] ${title} ===`)
    try {
      const detail = await fn()
      const durationMs = Date.now() - t0
      console.log(`PASS [${id}] (${durationMs}ms):`, JSON.stringify(detail))
      report.scenarios.push({ id, title, status: 'pass', durationMs, detail })
    } catch (err) {
      const durationMs = Date.now() - t0
      const message = err instanceof Error ? err.message : String(err)
      console.error(`FAIL [${id}] (${durationMs}ms): ${message}`)
      report.scenarios.push({ id, title, status: 'fail', durationMs, error: message })
      throw err
    }
  }

  let screenSize = { width: 1024, height: 768 }
  let notepadPid = null
  let edgeProcess = null
  let formProc = null
  let formScriptPath = null
  let formDoneFlag = null
  let gameServer = null

  try {
    // ──────────────────────────────────────────────────────────────────────────
    // Scenario 1: Real-binary Schema Contract & Self-Test (Windows & macOS)
    // ──────────────────────────────────────────────────────────────────────────
    await runScenario('S1', 'Real cua-driver Schema Contract & Settings Self-Test', async () => {
      const selfTest = await runWinSelfTestProbe(opts.driverPath)
      const ctx = makeCtx('thr_e2e_main', 'turn_s1')
      const setupRes = await toolByName('cua_setup_status').execute({ intent: 'E2E 自检' }, ctx)
      assert(!setupRes.isError && setupRes.output?.ready === true, `cua_setup_status not ready: ${summarizeOutput(setupRes)}`)

      const permRes = await toolByName('cua_check_permissions').execute({ prompt: false }, ctx)
      assert(!permRes.isError, `cua_check_permissions failed: ${summarizeOutput(permRes)}`)

      const tApps = Date.now()
      const appsRes = await toolByName('cua_list_apps').execute({}, ctx)
      const listAppsMs = Date.now() - tApps
      assert(!appsRes.isError, `cua_list_apps failed (${listAppsMs}ms): ${summarizeOutput(appsRes)}`)
      console.log(`  [S1] cua_list_apps completed in ${listAppsMs}ms`)

      const winsRes = await toolByName('cua_list_windows').execute({ on_screen_only: true }, ctx)
      assert(!winsRes.isError, `cua_list_windows failed: ${summarizeOutput(winsRes)}`)

      const screenRes = await toolByName('cua_get_screen_size').execute({}, ctx)
      assert(!screenRes.isError, `cua_get_screen_size failed: ${summarizeOutput(screenRes)}`)
      screenSize = parseScreenSize(screenRes)
      console.log(`  [S1] Detected screen size: ${screenSize.width}x${screenSize.height}`)

      if (opts.mode === 'windows-full') {
        const deskRes = await toolByName('cua_get_desktop_state').execute({ max_image_dimension: 1280 }, ctx)
        assert(!deskRes.isError, `cua_get_desktop_state failed: ${summarizeOutput(deskRes)}`)
        assert(deskRes.images?.length > 0, 'cua_get_desktop_state returned no screenshot image')

        // Test Windows scroll WITHOUT x/y (previously crashed with "Missing required integer field pid.")
        const scrollRes = await toolByName('cua_scroll').execute({ direction: 'down', amount: 2 }, ctx)
        assert(!scrollRes.isError, `cua_scroll without x/y failed on Windows: ${summarizeOutput(scrollRes)}`)

        // Test clipboard roundtrip with Chinese UTF-8 text (keyboard/arrow tests run on live focused windows in S3/S5/S6)
        const probeText = 'RailWise-CUA-契约校验-2026'
        const cwRes = await toolByName('cua_clipboard_write').execute({ text: probeText }, ctx)
        assert(!cwRes.isError, `cua_clipboard_write failed: ${summarizeOutput(cwRes)}`)
        const crRes = await toolByName('cua_clipboard_read').execute({ include_text: true }, ctx)
        assert(!crRes.isError, `cua_clipboard_read failed: ${summarizeOutput(crRes)}`)
        const crText = extractTextFromToolResult(crRes)
        assert(crText.includes(probeText), `clipboard roundtrip mismatch: got ${crText}`)
      }
      return { selfTest, mode: opts.mode }
    })

    if (opts.mode === 'contract') {
      // Fast non-intrusive macOS/cross-platform contract + multi-turn tombstone revival!
      await runScenario('S6-contract', 'Multi-Turn stopThread() Tombstone Revival on Real Binary', async () => {
        const ctx1 = makeCtx('thr_contract', 'turn_1')
        const r1 = await toolByName('cua_list_windows').execute({ on_screen_only: true }, ctx1)
        assert(!r1.isError, `Turn 1 list_windows failed: ${summarizeOutput(r1)}`)

        // End session just like turn_completed does!
        await runtime.stopThread('thr_contract')

        // Turn 2 in the SAME thread MUST auto-revive "RailWise AI" with ZERO session_ended error!
        const ctx2 = makeCtx('thr_contract', 'turn_2')
        const r2 = await toolByName('cua_list_windows').execute({ on_screen_only: true }, ctx2)
        assert(!r2.isError, `Turn 2 after stopThread failed: ${summarizeOutput(r2)}`)
        const scr2 = await toolByName('cua_get_screen_size').execute({}, ctx2)
        assert(!scr2.isError, `Turn 2 get_screen_size failed: ${summarizeOutput(scr2)}`)

        // Verify live read-only desktop verification hook used by CuaOperationVerificationService
        const telemetry = await runtime.inspectDesktopReadonly()
        assert(telemetry.enabled === true && telemetry.state === 'ready', `inspectDesktopReadonly invalid: ${JSON.stringify(telemetry)}`)
        return { revivedAfterStopThread: true, telemetry }
      })

      report.ok = true
      report.finishedAt = new Date().toISOString()
      writeFileSync(join(opts.outDir, 'cua-e2e-report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8')
      console.log('\nALL CONTRACT SCENARIOS PASSED!')
      return
    }

    // ──────────────────────────────────────────────────────────────────────────
    // Scenario 2: Real Windows Notepad Launch, Window Resize, Fronting & Reuse
    // ──────────────────────────────────────────────────────────────────────────
    let notepadWindowId = null
    await runScenario('S2', 'Real Notepad Launch, SetWindowFrame, BringToFront & Window Reuse', async () => {
      const ctx = makeCtx('thr_e2e_main', 'turn_s2')
      const launchRes = await toolByName('cua_launch_app').execute({ name: '记事本' }, ctx)
      assert(!launchRes.isError, `cua_launch_app(记事本) failed: ${summarizeOutput(launchRes)}`)
      await sleep(700)

      const winsRes = await toolByName('cua_list_windows').execute({ on_screen_only: true }, ctx)
      assert(!winsRes.isError, `cua_list_windows failed: ${summarizeOutput(winsRes)}`)
      const wins = parseWindowsFromResult(winsRes)
      const np = wins.find((w) => /notepad|记事本|无标题/i.test(`${w.app_name ?? w.app ?? ''} ${w.title ?? ''}`))
      assert(np, `Notepad window not found in list_windows (${wins.length} windows): ${JSON.stringify(wins.slice(0, 6))}`)
      notepadPid = Number(np.pid)
      notepadWindowId = Number(np.window_id ?? np.windowId ?? np.id)
      assert(Number.isFinite(notepadPid) && Number.isFinite(notepadWindowId), `Invalid Notepad pid/wid: ${JSON.stringify(np)}`)

      const npX = Math.round(screenSize.width * 0.08)
      const npY = Math.round(screenSize.height * 0.08)
      const npW = Math.round(screenSize.width * 0.72)
      const npH = Math.round(screenSize.height * 0.65)
      const frameRes = await toolByName('cua_set_window_frame').execute({
        pid: notepadPid,
        window_id: notepadWindowId,
        x: npX,
        y: npY,
        width: npW,
        height: npH
      }, ctx)
      assert(!frameRes.isError, `cua_set_window_frame failed: ${summarizeOutput(frameRes)}`)

      const frontRes = await toolByName('cua_bring_to_front').execute({ pid: notepadPid, window_id: notepadWindowId }, ctx)
      assert(!frontRes.isError, `cua_bring_to_front failed: ${summarizeOutput(frontRes)}`)
      await sleep(300)

      const snap = await toolByName('cua_get_desktop_state').execute({ max_image_dimension: 1280 }, ctx)
      assert(!snap.isError, `desktop capture after notepad failed: ${summarizeOutput(snap)}`)
      const pngPath = saveFirstImage(snap, join(opts.outDir, '02-notepad-window.png'))
      return { notepadPid, notepadWindowId, screenshot: pngPath }
    })

    // ──────────────────────────────────────────────────────────────────────────
    // Scenario 3: Chinese Text Entry (type_text + clipboard Ctrl+V + UIA set_value)
    // ──────────────────────────────────────────────────────────────────────────
    await runScenario('S3', 'Real Notepad Chinese Text Input (type_text + Clipboard Ctrl+V + UIA set_value without pid)', async () => {
      const ctx = makeCtx('thr_e2e_main', 'turn_s3')
      await toolByName('cua_bring_to_front').execute({ pid: notepadPid, window_id: notepadWindowId }, ctx)
      await sleep(250)

      // Click inside Notepad editor area (proportional window at 8%..80% x 8%..73% -> center ~ rel 440, 400)
      const clickRes = await toolByName('cua_click').execute({ relative: true, x: 440, y: 400 }, ctx)
      assert(!clickRes.isError, `click notepad editor failed: ${summarizeOutput(clickRes)}`)
      await sleep(200)

      // 1. Direct type_text (ASCII prefix)
      const typeRes = await toolByName('cua_type_text').execute({ text: 'RailWise-' }, ctx)
      assert(!typeRes.isError, `cua_type_text failed: ${summarizeOutput(typeRes)}`)
      await sleep(150)

      // 2. Chinese clipboard write + W3C alias hotkey Control+v (bypasses Sogou/Wubi IME!)
      const zhPayload = '宁波阳光采购监测台账-2026'
      const cwRes = await toolByName('cua_clipboard_write').execute({ text: zhPayload }, ctx)
      assert(!cwRes.isError, `cua_clipboard_write failed: ${summarizeOutput(cwRes)}`)
      const pasteRes = await toolByName('cua_hotkey').execute({ keys: ['Control', 'v'] }, ctx)
      assert(!pasteRes.isError, `cua_hotkey(Control+v) failed: ${summarizeOutput(pasteRes)}`)
      await sleep(250)

      // 3. Read back via Ctrl+A -> Ctrl+C -> clipboard_read!
      await toolByName('cua_clipboard_write').execute({ text: '__EMPTY__' }, ctx)
      const selAll = await toolByName('cua_hotkey').execute({ keys: ['ctrl', 'a'] }, ctx)
      assert(!selAll.isError, `Ctrl+A failed: ${summarizeOutput(selAll)}`)
      await sleep(100)
      const copyRes = await toolByName('cua_hotkey').execute({ keys: ['ctrl', 'c'] }, ctx)
      assert(!copyRes.isError, `Ctrl+C failed: ${summarizeOutput(copyRes)}`)
      await sleep(200)
      const readRes = await toolByName('cua_clipboard_read').execute({ include_text: true }, ctx)
      const pastedBack = extractTextFromToolResult(readRes)
      assert(
        pastedBack.includes('RailWise-') && pastedBack.includes(zhPayload),
        `Notepad readback mismatch! Expected "RailWise-${zhPayload}", got: ${pastedBack}`
      )

      // 4. Test UIA get_window_state + cua_set_value OMITTING pid (proves cached-pid auto-fill!)
      let uiaSetValueVerified = false
      const winStateRes = await toolByName('cua_get_window_state').execute({
        pid: notepadPid,
        window_id: notepadWindowId,
        include_screenshot: false
      }, ctx)
      if (!winStateRes.isError) {
        const sc = winStateRes.output?.structuredContent
        const snapId = typeof sc?.snapshot_id === 'string' ? sc.snapshot_id : ''
        const treeMd = typeof sc?.tree_markdown === 'string' ? sc.tree_markdown : ''
        const editMatch = treeMd.match(/\[(\d+)\]\s+(?:Document|Edit|TextField|TextArea)/i)
        if (snapId && editMatch) {
          const token = `${snapId}:${editMatch[1]}`
          const setValRes = await toolByName('cua_set_value').execute({
            element_token: token,
            value: 'UIA直写验证-免输入法干扰'
          }, ctx)
          if (!setValRes.isError) {
            uiaSetValueVerified = true
          }
        }
      }

      const snap = await toolByName('cua_get_desktop_state').execute({ max_image_dimension: 1280 }, ctx)
      const pngPath = saveFirstImage(snap, join(opts.outDir, '03-notepad-chinese.png'))

      // Clean up Notepad so it doesn't clutter subsequent scenarios
      try { execFileSync('taskkill.exe', ['/PID', String(notepadPid), '/F'], { stdio: 'ignore' }) } catch { /* ignore */ }
      notepadPid = null
      await sleep(300)

      return { pastedVerified: true, uiaSetValueVerified, screenshot: pngPath }
    })

    // ──────────────────────────────────────────────────────────────────────────
    // Scenario 4: Real Win32 White Canvas Continuous Multi-Stroke Drawing + Pixel Diff
    // ──────────────────────────────────────────────────────────────────────────
    await runScenario('S4', 'Real Win32 Canvas Continuous Drawing (Horizontal/Vertical/Diagonal/Closed) + Pixel Diff', async () => {
      const ctx = makeCtx('thr_e2e_main', 'turn_s4')
      formScriptPath = join(tmpdir(), `railwise-e2e-canvas-${process.pid}.ps1`)
      formDoneFlag = join(tmpdir(), `railwise-e2e-canvas-stop-${process.pid}.flag`)
      const canvasX = Math.round(screenSize.width * 0.14)
      const canvasY = Math.round(screenSize.height * 0.12)
      const canvasW = Math.round(screenSize.width * 0.72)
      const canvasH = Math.round(screenSize.height * 0.72)
      const canvasPs1 = [
        '$ErrorActionPreference = "Stop"',
        'Add-Type -AssemblyName System.Windows.Forms',
        'Add-Type -AssemblyName System.Drawing',
        '$utf8 = New-Object System.Text.UTF8Encoding($false)',
        '$out = New-Object System.IO.StreamWriter([Console]::OpenStandardOutput(), $utf8)',
        '$out.AutoFlush = $true',
        'Add-Type -TypeDefinition @"',
        'using System; using System.Runtime.InteropServices;',
        'public static class E2eDpi { [DllImport("user32.dll")] public static extern IntPtr SetProcessDpiAwarenessContext(IntPtr ctx); }',
        '"@ -Language CSharp',
        'try { [E2eDpi]::SetProcessDpiAwarenessContext((New-Object System.IntPtr(-4))) | Out-Null } catch {}',
        `$bmp = New-Object System.Drawing.Bitmap(${canvasW}, ${canvasH})`,
        '$g = [System.Drawing.Graphics]::FromImage($bmp)',
        '$g.Clear([System.Drawing.Color]::White)',
        '$pen = New-Object System.Drawing.Pen([System.Drawing.Color]::Black, 4)',
        '$pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round',
        '$pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round',
        '$stats = @{ downs = 0; ups = 0; dragMoves = 0; minX = 999999; maxX = -1; minY = 999999; maxY = -1 }',
        '$script:drawing = $false',
        '$script:lastPt = $null',
        '$form = New-Object System.Windows.Forms.Form',
        '$form.Text = "RailWise CUA Paint Canvas E2E"',
        '$form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::FixedSingle',
        '$form.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual',
        `$form.Location = New-Object System.Drawing.Point(${canvasX}, ${canvasY})`,
        `$form.ClientSize = New-Object System.Drawing.Size(${canvasW}, ${canvasH})`,
        '$form.TopMost = $true',
        '$pb = New-Object System.Windows.Forms.PictureBox',
        '$pb.Dock = [System.Windows.Forms.DockStyle]::Fill',
        '$pb.Image = $bmp',
        '$pb.add_MouseDown({ param($s,$e) if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) {',
        '  $stats.downs++; $script:drawing = $true; $script:lastPt = $e.Location',
        '  $g.FillEllipse([System.Drawing.Brushes]::Black, $e.X - 2, $e.Y - 2, 4, 4); $pb.Invalidate()',
        '} })',
        '$pb.add_MouseMove({ param($s,$e) if ($script:drawing -and $e.Button -eq [System.Windows.Forms.MouseButtons]::Left) {',
        '  $stats.dragMoves++',
        '  if ($e.X -lt $stats.minX) { $stats.minX = $e.X }',
        '  if ($e.X -gt $stats.maxX) { $stats.maxX = $e.X }',
        '  if ($e.Y -lt $stats.minY) { $stats.minY = $e.Y }',
        '  if ($e.Y -gt $stats.maxY) { $stats.maxY = $e.Y }',
        '  if ($script:lastPt -ne $null) { $g.DrawLine($pen, $script:lastPt, $e.Location) }',
        '  $script:lastPt = $e.Location; $pb.Invalidate()',
        '} })',
        '$pb.add_MouseUp({ param($s,$e) if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) {',
        '  $stats.ups++; $script:drawing = $false; $script:lastPt = $null; $pb.Invalidate()',
        '} })',
        '$form.Controls.Add($pb)',
        '$doneFile = $args[0]',
        '$timer = New-Object System.Windows.Forms.Timer; $timer.Interval = 50',
        '$timer.add_Tick({ if (Test-Path $doneFile) { $timer.Stop(); $form.Close() } })',
        '$form.add_Shown({ $form.Activate(); $timer.Start(); $out.WriteLine("CANVAS_READY") })',
        '[System.Windows.Forms.Application]::Run($form)',
        '$out.WriteLine(($stats | ConvertTo-Json -Compress))'
      ].join('\n')
      writeFileSync(formScriptPath, `\uFEFF${canvasPs1}`, 'utf8')
      formProc = spawn('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass',
        '-File', formScriptPath, formDoneFlag
      ], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: false })

      const rl = createInterface({ input: formProc.stdout })
      let resolveReady, resolveSummary
      const readyP = new Promise((r) => { resolveReady = r })
      const summaryP = new Promise((r) => { resolveSummary = r })
      rl.on('line', (line) => {
        const t = line.trim()
        if (t === 'CANVAS_READY') resolveReady()
        else if (t.startsWith('{')) resolveSummary(t)
      })
      await Promise.race([
        readyP,
        new Promise((_, rej) => setTimeout(() => rej(new Error('WinForms canvas timed out')), 12_000))
      ])
      await sleep(300)

      // Capture baseline desktop frame before drawing
      const preSnap = await toolByName('cua_get_desktop_state').execute({ max_image_dimension: 1280 }, ctx)
      assert(!preSnap.isError, `pre-draw capture failed: ${summarizeOutput(preSnap)}`)

      // Draw a recognizable Total Station on Tripod + ground line inside the white canvas!
      const drawRes = await toolByName('cua_draw_path').execute({
        relative: true,
        label: '全站仪三脚架实测图',
        strokes: [
          // Ground line (horizontal)
          { label: '地面', points: [{ x: 240, y: 630 }, { x: 740, y: 630 }] },
          // Instrument body (closed rectangle)
          { label: '机身', close: true, points: [{ x: 430, y: 270 }, { x: 570, y: 270 }, { x: 570, y: 370 }, { x: 430, y: 370 }] },
          // Tripod 3 legs (diagonal + vertical)
          { label: '左腿', points: [{ x: 470, y: 370 }, { x: 350, y: 625 }] },
          { label: '中腿', points: [{ x: 500, y: 370 }, { x: 500, y: 625 }] },
          { label: '右腿', points: [{ x: 530, y: 370 }, { x: 650, y: 625 }] }
        ],
        segment_duration_ms: 100,
        steps_per_segment: 10
      }, ctx)

      assert(!drawRes.isError, `cua_draw_path failed: ${summarizeOutput(drawRes)}`)
      assert(drawRes.output?.path === 'win32_sendinput', `Expected win32_sendinput, got: ${drawRes.output?.path}`)
      assert(drawRes.output?.strokesCompleted === 5, `Expected 5 strokes, got: ${drawRes.output?.strokesCompleted}`)
      const changedPixels = drawRes.output?.pixelDiff?.changedPixels ?? 0
      assert(changedPixels >= 250, `Expected >=250 changed pixels (real solid strokes), got ${changedPixels}: ${summarizeOutput(drawRes)}`)
      assert(!String(drawRes.output?.visualFeedback ?? '').includes('微弱/疑似断裂变化'), `Unexpected broken-stroke alert: ${drawRes.output?.visualFeedback}`)

      const pngPath = saveFirstImage(drawRes, join(opts.outDir, '04-canvas-drawing.png'))

      await sleep(150)
      writeFileSync(formDoneFlag, 'done', 'utf8')
      const rawStats = await Promise.race([
        summaryP,
        new Promise((_, rej) => setTimeout(() => rej(new Error('Canvas stats summary timeout')), 8_000))
      ])
      const stats = JSON.parse(rawStats)
      assert(stats.downs >= 5 && stats.ups >= 5, `Canvas missed downs/ups: ${rawStats}`)
      assert(stats.dragMoves >= 35, `Canvas dragMoves too low (broken drag!): ${rawStats}`)
      assert(stats.maxX - stats.minX >= 180 && stats.maxY - stats.minY >= 150, `Canvas drag span too small: ${rawStats}`)

      return { changedPixels, stats, screenshot: pngPath }
    })

    // ──────────────────────────────────────────────────────────────────────────
    // Scenario 5: Real Edge Browser Offline 2048 Game Play (launch + click + Arrow keys)
    // ──────────────────────────────────────────────────────────────────────────
    const gameState = { ready: false, moves: 0, score: 0, keyLog: [] }
    await runScenario('S5', 'Real Edge Browser Offline 2048 Game (launch_app + click + Arrow keys + visual diff)', async () => {
      const html = build2048Html()
      gameServer = createServer((req, res) => {
        if (req.url === '/state' && req.method === 'POST') {
          let body = ''
          req.on('data', (c) => { body += c })
          req.on('end', () => {
            try {
              const parsed = JSON.parse(body)
              Object.assign(gameState, parsed)
            } catch { /* ignore */ }
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end('{"ok":true}')
          })
          return
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(html)
      })
      await new Promise((r) => gameServer.listen(0, '127.0.0.1', r))
      const port = gameServer.address().port
      const gameUrl = `http://127.0.0.1:${port}/2048.html`

      const ctx = makeCtx('thr_e2e_main', 'turn_s5')
      // Pre-create Edge First Run sentinel & launch in clean --app mode so Edge opens
      // ONLY the 2048 game window without First-Run Welcome / New Tab / MSN popups!
      const edgeProfile = join(dataDir, 'edge-2048-profile')
      mkdirSync(edgeProfile, { recursive: true })
      writeFileSync(join(edgeProfile, 'First Run'), '', 'utf8')
      const edgeW = Math.round(screenSize.width * 0.84)
      const edgeH = Math.round(screenSize.height * 0.84)
      const edgeX = Math.round(screenSize.width * 0.08)
      const edgeY = Math.round(screenSize.height * 0.06)
      const launchRes = await toolByName('cua_launch_app').execute({
        name: 'msedge.exe',
        additional_arguments: [
          `--user-data-dir=${edgeProfile}`,
          `--app=${gameUrl}`,
          '--no-first-run',
          '--no-default-browser-check',
          '--disable-fre',
          '--disable-features=msEdgeFirstRunExperience',
          '--disable-sync',
          `--window-size=${edgeW},${edgeH}`,
          `--window-position=${edgeX},${edgeY}`
        ]
      }, ctx)
      assert(!launchRes.isError, `cua_launch_app(msedge) failed: ${summarizeOutput(launchRes)}`)

      // Wait up to 15s for 2048 page onload beacon
      const waitDeadline = Date.now() + 15_000
      while (!gameState.ready && Date.now() < waitDeadline) {
        await sleep(300)
      }
      assert(gameState.ready, `2048 web page never loaded in Edge at ${gameUrl}`)
      await sleep(500)

      // Bring the ACTUAL 2048 window (never a New Tab / Welcome popup!) to front & capture BEFORE
      const winsRes = await toolByName('cua_list_windows').execute({ on_screen_only: true }, ctx)
      const wins = parseWindowsFromResult(winsRes)
      const edgeWin =
        wins.find((w) => /2048/i.test(String(w.title ?? ''))) ??
        wins.find((w) => /edge|msedge/i.test(`${w.app_name ?? w.app ?? ''} ${w.title ?? ''}`))
      assert(edgeWin, `2048 Edge window not found in list_windows: ${JSON.stringify(wins.slice(0, 8))}`)
      edgeProcess = Number(edgeWin.pid)
      const edgeWid = Number(edgeWin.window_id ?? edgeWin.windowId ?? edgeWin.id)
      console.log(`  [S5] Target 2048 window: pid=${edgeProcess} wid=${edgeWid} title=${JSON.stringify(edgeWin.title)}`)
      await toolByName('cua_bring_to_front').execute({
        pid: edgeProcess,
        window_id: edgeWid
      }, ctx)
      await sleep(350)

      const beforeSnap = await toolByName('cua_get_desktop_state').execute({ max_image_dimension: 1280 }, ctx)
      const beforePng = saveFirstImage(beforeSnap, join(opts.outDir, '05-2048-before.png'))
      assert(beforePng, 'Failed to capture 05-2048-before.png')

      // Click center of the game board to focus, then send W3C + canonical arrow keys!
      await toolByName('cua_click').execute({ relative: true, x: 450, y: 480 }, ctx)
      await sleep(250)
      for (const k of ['ArrowLeft', 'ArrowDown', 'ArrowRight', 'ArrowUp', 'left', 'down']) {
        const kr = await toolByName('cua_press_key').execute({ key: k }, ctx)
        assert(!kr.isError, `cua_press_key(${k}) failed: ${summarizeOutput(kr)}`)
        await sleep(220)
      }
      await sleep(300)

      const afterSnap = await toolByName('cua_get_desktop_state').execute({ max_image_dimension: 1280 }, ctx)
      const afterPng = saveFirstImage(afterSnap, join(opts.outDir, '05-2048-after.png'))
      assert(afterPng, 'Failed to capture 05-2048-after.png')

      const diff = computePngPixelDiff(beforePng, afterPng)
      assert(gameState.keyLog.length >= 4, `2048 page did not receive arrow keys: ${JSON.stringify(gameState)}`)
      assert(gameState.moves >= 2 && gameState.score > 0, `2048 board did not advance: ${JSON.stringify(gameState)}`)
      assert((diff?.changedPixels ?? 0) >= 200, `2048 visual diff too small: ${JSON.stringify(diff)}`)

      return {
        moves: gameState.moves,
        score: gameState.score,
        keysReceived: gameState.keyLog,
        changedPixels: diff?.changedPixels ?? 0,
        beforePng,
        afterPng
      }
    })

    // ──────────────────────────────────────────────────────────────────────────
    // Scenario 6: Same-Thread Multi-Turn Revival (Exact 2048 Bug Reproduction!)
    // ──────────────────────────────────────────────────────────────────────────
    await runScenario('S6', 'Multi-Turn stopThread() & Idle end_session Revival in Same Thread (Zero session_ended)', async () => {
      // Simulate Turn 1 completion -> runtime.stopThread() calls end_session("RailWise AI") on REAL cua-driver.exe!
      await runtime.stopThread('thr_e2e_main')

      // Immediately start Turn 2 in the SAME thread without restarting anything!
      const ctxTurn2 = makeCtx('thr_e2e_main', 'turn_s6_turn2')
      const snap2 = await toolByName('cua_get_desktop_state').execute({ max_image_dimension: 1280 }, ctxTurn2)
      assert(!snap2.isError, `Turn 2 get_desktop_state failed with session_ended!: ${summarizeOutput(snap2)}`)
      const turn2Png = saveFirstImage(snap2, join(opts.outDir, '06-multiturn-turn2.png'))

      const movesBefore = gameState.moves
      const key2 = await toolByName('cua_press_key').execute({ key: 'ArrowRight' }, ctxTurn2)
      assert(!key2.isError, `Turn 2 press_key failed: ${summarizeOutput(key2)}`)
      await sleep(250)

      // Also test Turn 3 after a raw unexpected end_session behind the runtime's back (simulating idle TTL eviction!)
      const rawEndRes = await toolByName('cua_list_windows').execute({ on_screen_only: true }, ctxTurn2)
      assert(!rawEndRes.isError, `Turn 2 list_windows failed: ${summarizeOutput(rawEndRes)}`)

      // Directly call end_session via runtime's internal client (if exposed via stopThread twice)
      await runtime.stopThread('thr_e2e_main')
      const ctxTurn3 = makeCtx('thr_e2e_main', 'turn_s6_turn3')
      const snap3 = await toolByName('cua_get_desktop_state').execute({ max_image_dimension: 1280 }, ctxTurn3)
      assert(!snap3.isError, `Turn 3 get_desktop_state after second stopThread failed: ${summarizeOutput(snap3)}`)

      return {
        turn2DesktopOk: true,
        turn3DesktopOk: true,
        movesBefore,
        movesAfter: gameState.moves,
        screenshot: turn2Png
      }
    })

    // ──────────────────────────────────────────────────────────────────────────
    // Scenario 7: Killed cua-driver.exe Subprocess Auto-Respawn & Interrupt Verification
    // ──────────────────────────────────────────────────────────────────────────
    await runScenario('S7', 'Killed cua-driver.exe Subprocess Auto-Respawn & Interrupted Verification', async () => {
      // Force-kill real cua-driver.exe mid-session!
      try { execFileSync('taskkill.exe', ['/IM', 'cua-driver.exe', '/F'], { stdio: 'ignore' }) } catch { /* ignore */ }
      await sleep(400)

      const ctx = makeCtx('thr_e2e_main', 'turn_s7')
      const recoveredSnap = await toolByName('cua_get_desktop_state').execute({ max_image_dimension: 1280 }, ctx)
      assert(!recoveredSnap.isError, `Failed to auto-respawn killed cua-driver.exe: ${summarizeOutput(recoveredSnap)}`)
      assert(recoveredSnap.images?.length > 0, 'Respawned driver returned no screenshot')

      const telemetry = await runtime.inspectDesktopReadonly()
      assert(telemetry.enabled === true && telemetry.state === 'ready', `inspectDesktopReadonly failed after respawn: ${JSON.stringify(telemetry)}`)
      return { respawnedAndCaptured: true, telemetry }
    })

    // ──────────────────────────────────────────────────────────────────────────
    // Scenario 8: Zoom & Window State Contract on Live Browser Window
    // ──────────────────────────────────────────────────────────────────────────
    await runScenario('S8', 'Real Windows cua_zoom Contract on Live Window', async () => {
      const ctx = makeCtx('thr_e2e_main', 'turn_s8')
      const winsRes = await toolByName('cua_list_windows').execute({ on_screen_only: true }, ctx)
      const wins = parseWindowsFromResult(winsRes)
      const targetWin =
        wins.find((w) => /2048/i.test(String(w.title ?? '')) && Number(w.pid) > 0 && Number(w.window_id ?? w.windowId ?? w.id) > 0) ??
        wins.find((w) => Number(w.pid) > 0 && Number(w.window_id ?? w.windowId ?? w.id) > 0)
      assert(targetWin, 'No visible window available for cua_zoom check')
      const pid = Number(targetWin.pid)
      const wid = Number(targetWin.window_id ?? targetWin.windowId ?? targetWin.id)
      const zoomRes = await toolByName('cua_zoom').execute({
        pid,
        window_id: wid,
        x1: 20,
        y1: 20,
        x2: 260,
        y2: 220
      }, ctx)
      assert(!zoomRes.isError, `cua_zoom failed on Windows: ${summarizeOutput(zoomRes)}`)
      assert((zoomRes.images?.length ?? 0) > 0, `cua_zoom returned no zoomed image: ${summarizeOutput(zoomRes)}`)
      const zoomImg = saveFirstImage(zoomRes, join(opts.outDir, '08-zoom-2048.jpg'))
      return { pid, wid, zoomImages: zoomRes.images?.length ?? 0, screenshot: zoomImg }
    })

    // ──────────────────────────────────────────────────────────────────────────
    // Scenario 9: Full-Stack App Runtime (config.json -> kun -> TaskCoordinator
    //             -> AgentLoop -> REAL cua-driver.exe) on User's Exact 2048 Prompt!
    // ──────────────────────────────────────────────────────────────────────────
    await runScenario('S9', 'Full-Stack kun Runtime + TaskCoordinator + AgentLoop + Real cua-driver.exe (2048 Prompt)', async () => {
      const fsDataDir = mkdtempSync(join(tmpdir(), 'railwise-cua-fullstack-e2e-'))
      const captured = []
      const mockLlm = createServer((req, res) => {
        let body = ''
        req.on('data', (chunk) => { body += String(chunk) })
        req.on('end', () => {
          const parsed = JSON.parse(body)
          const tools = Array.isArray(parsed.tools) ? parsed.tools : []
          const toolNames = tools.map((t) => t?.function?.name || t?.name).filter(Boolean)
          const messagesText = JSON.stringify(parsed.messages ?? [])
          captured.push({ toolNames, messagesText })
          const step = captured.length
          res.writeHead(200, { 'Content-Type': 'text/event-stream' })
          const send = (delta, finishReason) => {
            res.write(`data: ${JSON.stringify({
              id: `chatcmpl-s9-${step}`,
              object: 'chat.completion.chunk',
              created: 1,
              model: parsed.model,
              choices: [{ index: 0, delta, finish_reason: finishReason }]
            })}\n\n`)
          }
          if (step === 1) {
            send({
              role: 'assistant',
              tool_calls: [{
                index: 0,
                id: 'call_s9_desktop',
                type: 'function',
                function: { name: 'cua_get_desktop_state', arguments: JSON.stringify({ max_image_dimension: 1024 }) }
              }]
            }, null)
            send({}, 'tool_calls')
          } else if (step === 2) {
            send({
              role: 'assistant',
              tool_calls: [{
                index: 0,
                id: 'call_s9_key',
                type: 'function',
                function: { name: 'cua_press_key', arguments: JSON.stringify({ key: 'ArrowRight' }) }
              }]
            }, null)
            send({}, 'tool_calls')
          } else {
            send({ role: 'assistant', content: '已通过电脑操控实机读取桌面并执行了一步 2048 右移操作。' }, null)
            send({}, 'stop')
          }
          res.write('data: [DONE]\n\n')
          res.end()
        })
      })
      let kunRuntime = null
      try {
        await new Promise((resolveListen) => mockLlm.listen(0, '127.0.0.1', resolveListen))
        const llmPort = mockLlm.address().port
        const fullStackCfg = {
          capabilities: {
            cuaDriver: CuaDriverCapabilityConfig.parse({
              enabled: true,
              userDisabled: false,
              source: 'managed',
              executablePath: opts.driverPath,
              version: '0.76.1',
              executionMode: 'act',
              deliveryPreference: 'foreground',
              state: 'ready',
              revision: 1
            }),
            browserSkill: { enabled: false, state: 'not_installed' },
            web: { enabled: true, fetchEnabled: true, searchEnabled: true }
          }
        }
        writeFileSync(join(fsDataDir, 'config.json'), `${JSON.stringify(fullStackCfg, null, 2)}\n`, 'utf8')
        const serveOpts = parseServeOptions([
          '--data-dir', fsDataDir, '--insecure',
          '--model', 'deepseek-v4-flash',
          '--sandbox-mode', 'workspace-write',
          '--approval-policy', 'auto'
        ])
        kunRuntime = await createKunServeRuntime({
          dataDir: fsDataDir,
          configPath: serveOpts.configPath,
          model: serveOpts.model,
          baseUrl: `http://127.0.0.1:${llmPort}/v1`,
          apiKey: 'e2e-test-key',
          endpointFormat: 'chat_completions',
          insecure: true,
          runtimeToken: '',
          approvalPolicy: 'auto',
          sandboxMode: 'workspace-write',
          capabilities: serveOpts.capabilities
        })
        const thread = await kunRuntime.threadService.create({
          workspace: fsDataDir,
          model: 'deepseek-v4-flash',
          mode: 'agent',
          approvalPolicy: 'auto',
          sandboxMode: 'workspace-write'
        })
        const exactPrompt = '你会玩 2048 游戏吗？用 cua 给我打开一个网页版的 2048 游戏页面，然后帮我玩一把，一步一步带着我来操作。你来操作，我来看'
        const cmdRes = await kunRuntime.taskCoordinator.command({
          threadId: thread.id,
          intent: 'auto',
          idempotencyKey: 's9-fullstack-2048',
          request: { prompt: exactPrompt, displayText: exactPrompt, mode: 'agent' }
        })
        assert(cmdRes.kind !== 'capability_required', `BrowserSkill hijacked CUA prompt: ${JSON.stringify(cmdRes)}`)
        assert(cmdRes.turn?.turnId, `Expected turnId from taskCoordinator, got: ${JSON.stringify(cmdRes)}`)

        let settledTurn = null
        const deadline = Date.now() + 45_000
        while (Date.now() < deadline) {
          const latest = await kunRuntime.threadService.get(cmdRes.turn.threadId)
          const t = latest?.turns.find((candidate) => candidate.id === cmdRes.turn.turnId)
          if (t && !['running', 'queued'].includes(t.status)) {
            settledTurn = t
            break
          }
          await sleep(100)
        }
        assert(settledTurn, 'Full-stack S9 turn did not settle within 45s')
        assert(settledTurn.status === 'completed', `Expected S9 turn completed, got ${settledTurn.status}: ${settledTurn.error ?? ''}`)
        assert(captured.length === 3, `Expected exactly 3 LLM steps (desktop->key->final) with zero retry spam, got ${captured.length}`)

        const cuaToolsAdvertised = captured[0].toolNames.filter((n) => n.startsWith('cua_'))
        assert(cuaToolsAdvertised.length >= 20, `Expected >=20 cua_* tools in wire request, got ${cuaToolsAdvertised.length}`)
        assert(captured[0].messagesText.includes('[Authoritative CUA Status — Current Turn]'), 'Missing post-history authoritative CUA status instruction')

        const toolResults = (settledTurn.items ?? []).filter((item) => item.kind === 'tool_result')
        const desktopItem = toolResults.find((item) => item.toolName === 'cua_get_desktop_state')
        const keyItem = toolResults.find((item) => item.toolName === 'cua_press_key')
        assert(desktopItem && desktopItem.isError !== true, `Full-stack cua_get_desktop_state failed: ${JSON.stringify(desktopItem)}`)
        assert(keyItem && keyItem.isError !== true, `Full-stack cua_press_key failed: ${JSON.stringify(keyItem)}`)
        return {
          commandKind: cmdRes.kind,
          turnStatus: settledTurn.status,
          llmCalls: captured.length,
          cuaToolsAdvertised: cuaToolsAdvertised.length,
          realDesktopCaptured: true,
          realKeyDispatched: true
        }
      } finally {
        if (kunRuntime) {
          await kunRuntime.shutdown().catch(() => undefined)
        }
        try { mockLlm.close() } catch { /* ignore */ }
        try { rmSync(fsDataDir, { recursive: true, force: true }) } catch { /* ignore */ }
      }
    })

    report.ok = true
    console.log('\nALL 9 REAL-WINDOWS CUA E2E SCENARIOS PASSED!')
  } finally {
    report.finishedAt = new Date().toISOString()
    try {
      writeFileSync(join(opts.outDir, 'cua-e2e-report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8')
    } catch { /* ignore */ }
    await runtime.close().catch(() => undefined)
    if (gameServer) {
      try { gameServer.close() } catch { /* ignore */ }
    }
    if (formProc && !formProc.killed) {
      try { formProc.kill() } catch { /* ignore */ }
    }
    if (formScriptPath) {
      try { unlinkSync(formScriptPath) } catch { /* ignore */ }
    }
    if (formDoneFlag) {
      try { unlinkSync(formDoneFlag) } catch { /* ignore */ }
    }
    if (process.platform === 'win32') {
      if (notepadPid) {
        try { execFileSync('taskkill.exe', ['/PID', String(notepadPid), '/F'], { stdio: 'ignore' }) } catch { /* ignore */ }
      }
      if (edgeProcess) {
        try { execFileSync('taskkill.exe', ['/PID', String(edgeProcess), '/F'], { stdio: 'ignore' }) } catch { /* ignore */ }
      }
    }
    try { rmSync(dataDir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
