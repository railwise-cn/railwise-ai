import { spawn, type ChildProcess } from 'node:child_process'
import type { ToolResultImageRef } from '../contracts/items.js'

export type CuaSandboxRpcHandler = (
  method: string,
  params: Record<string, unknown>
) => Promise<{ result: unknown; images?: ToolResultImageRef[] }>

export type CuaCodeRunResult = {
  ok: boolean
  value?: unknown
  inspected: unknown[]
  logs: string[]
  rpcCalls: number
  images: ToolResultImageRef[]
  error?: string
  code?: string
}

const MAX_SCRIPT_BYTES = 64 * 1024
const DEFAULT_TIMEOUT_MS = 45_000
const MAX_TIMEOUT_MS = 120_000
const DEFAULT_MAX_RPC_CALLS = 80
const MAX_RPC_CALLS = 200
const MEMORY_MIB = 96
const IDLE_TTL_MS = 5 * 60 * 1000
const MAX_LINE_BYTES = 2 * 1024 * 1024

/**
 * Isolated persistent worker executed with ELECTRON_RUN_AS_NODE=1 and empty
 * ambient credentials. Scripts run inside a VM context with codeGeneration
 * disabled (no eval/new Function/wasm) and zero host fs/net/process access.
 * All desktop operations traverse the host RPC handler (which enforces
 * RailWise anti-self-click, sensitive-app blocklists, and per-app approvals).
 */
const WORKER_SCRIPT = String.raw`
const vm = require('node:vm');
const readline = require('node:readline');

const MAX_SLEEP_MS = 15000;
const pendingRpc = new Map();
let rpcSeq = 0;

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

let activeRun = null;

function rpc(method, params) {
  if (!activeRun) return Promise.reject(new Error('No active cua_run_code execution'));
  activeRun.rpcCalls += 1;
  if (activeRun.rpcCalls > activeRun.maxRpcCalls) {
    return Promise.reject(new Error('Exceeded maximum CUA driver calls (' + activeRun.maxRpcCalls + ') for a single script'));
  }
  const id = ++rpcSeq;
  return new Promise((resolve, reject) => {
    pendingRpc.set(id, { resolve, reject });
    send({ type: 'rpc', id, runId: activeRun.id, method, params: params || {} });
  });
}

function makeWindowHandle(meta) {
  const pid = meta.pid;
  const window_id = meta.window_id ?? meta.windowId ?? meta.id;
  const target = { kind: 'window', pid, window_id };
  return Object.freeze({
    pid,
    windowId: window_id,
    window_id,
    title: meta.title || '',
    bounds: meta.bounds,
    getState: (opts) => rpc('get_window_state', { pid, window_id, ...(opts || {}) }),
    getAccessibilityTree: (opts) => rpc('get_window_state', {
      pid,
      window_id,
      include_screenshot: false,
      showDiff: opts?.showDiff !== false,
      ...(opts || {})
    }),
    screenshot: (opts) => rpc('get_window_state', {
      pid,
      window_id,
      include_accessibility_tree: false,
      include_screenshot: true,
      ...(opts || {})
    }),
    click: (posOrToken, opts) => {
      const base = { pid, window_id, ...(opts || {}) };
      if (typeof posOrToken === 'string') { base.element_token = posOrToken; delete base.window_id; }
      else if (Array.isArray(posOrToken)) { base.x = posOrToken[0]; base.y = posOrToken[1]; }
      else if (posOrToken && typeof posOrToken === 'object') Object.assign(base, posOrToken);
      return rpc('click', base);
    },
    doubleClick: (posOrToken, opts) => {
      const base = { pid, window_id, ...(opts || {}) };
      if (typeof posOrToken === 'string') { base.element_token = posOrToken; delete base.window_id; }
      else if (Array.isArray(posOrToken)) { base.x = posOrToken[0]; base.y = posOrToken[1]; }
      else if (posOrToken && typeof posOrToken === 'object') Object.assign(base, posOrToken);
      return rpc('double_click', base);
    },
    rightClick: (posOrToken, opts) => {
      const base = { pid, window_id, ...(opts || {}) };
      if (typeof posOrToken === 'string') { base.element_token = posOrToken; delete base.window_id; }
      else if (Array.isArray(posOrToken)) { base.x = posOrToken[0]; base.y = posOrToken[1]; }
      else if (posOrToken && typeof posOrToken === 'object') Object.assign(base, posOrToken);
      return rpc('right_click', base);
    },
    setValue: (element_token, value, opts) => rpc('set_value', { pid, element_token: String(element_token), value: String(value), ...(opts || {}) }),
    typeText: (text, opts) => rpc('type_text', { pid, window_id, text: String(text), ...(opts || {}) }),
    pressKey: (key, opts) => rpc('press_key', { pid, window_id, key: String(key), ...(opts || {}) }),
    hotkey: (keys, opts) => rpc('hotkey', { pid, window_id, keys: Array.isArray(keys) ? keys : [String(keys)], ...(opts || {}) }),
    scroll: (opts) => rpc('scroll', { pid, window_id, ...(opts || {}) }),
    drag: (from, to, opts) => {
      const fromPt = Array.isArray(from) ? { from_x: from[0], from_y: from[1] } : (from && typeof from === 'object' ? { from_x: from.x, from_y: from.y } : {});
      const toPt = Array.isArray(to) ? { to_x: to[0], to_y: to[1] } : (to && typeof to === 'object' ? { to_x: to.x, to_y: to.y } : {});
      return rpc('drag', { pid, window_id, ...fromPt, ...toPt, ...(opts || {}) });
    },
    bringToFront: () => rpc('bring_to_front', { pid, window_id }),
    verifyState: (expect, opts) => rpc('verify_state', { pid, window_id, expect: Array.isArray(expect) ? expect : [expect], ...(opts || {}) }),
    zoom: (x1, y1, x2, y2) => rpc('zoom', { pid, window_id, x1, y1, x2, y2 }),
    invokeMenu: (path) => rpc('invoke_menu', { pid, window_id, path }),
    runSteps: (steps, opts) => rpc('run_steps', { pid, window_id, steps, observe: {}, ...(opts || {}) })
  });
}

function makeAppHandle(meta) {
  const pid = meta.pid;
  const appHandle = {
    pid,
    name: meta.name || '',
    bundleId: meta.bundle_id ?? meta.bundleId,
    windows: async () => {
      const res = await rpc('list_windows', { pid });
      const list = Array.isArray(res?.windows) ? res.windows : Array.isArray(res) ? res : [];
      return list.map((w) => makeWindowHandle({ ...w, pid: w.pid ?? pid }));
    },
    window: async (titleQuery) => {
      const wins = await appHandle.windows();
      if (!wins.length) throw new Error('No open windows found for app ' + (meta.name || pid));
      if (!titleQuery) return wins[0];
      const needle = String(titleQuery).toLowerCase();
      const matched = wins.find((w) => String(w.title || '').toLowerCase().includes(needle));
      if (!matched) throw new Error('No window matching "' + titleQuery + '" for app ' + (meta.name || pid));
      return matched;
    },
    getWindow: (titleQuery) => appHandle.window(titleQuery)
  };
  return Object.freeze(appHandle);
}

const cuaApi = Object.freeze({
  checkPermissions: () => rpc('check_permissions', { prompt: false }),
  listApps: (opts) => rpc('list_apps', opts || {}),
  listWindows: (opts) => rpc('list_windows', typeof opts === 'number' ? { pid: opts } : (opts || {})),
  launchApp: (app, opts) => {
    if (typeof app === 'string') {
      const trimmed = app.trim();
      const isBundle = /^[a-z0-9-]+(?:\.[a-z0-9-]+){2,}$/i.test(trimmed);
      return rpc('launch_app', { ...(isBundle ? { bundle_id: trimmed } : { name: trimmed }), ...(opts || {}) });
    }
    return rpc('launch_app', app || {});
  },
  getDesktopState: (opts) => rpc('get_desktop_state', opts || {}),
  getWindowState: (opts) => rpc('get_window_state', opts || {}),
  click: (opts) => rpc('click', opts || {}),
  doubleClick: (opts) => rpc('double_click', opts || {}),
  rightClick: (opts) => rpc('right_click', opts || {}),
  setValue: (opts) => rpc('set_value', opts || {}),
  typeText: (opts) => rpc('type_text', opts || {}),
  pressKey: (keyOrOpts, extra) => typeof keyOrOpts === 'string'
    ? rpc('press_key', { key: keyOrOpts, ...(extra || {}) })
    : rpc('press_key', keyOrOpts || {}),
  hotkey: (keysOrOpts, extra) => Array.isArray(keysOrOpts)
    ? rpc('hotkey', { keys: keysOrOpts, ...(extra || {}) })
    : rpc('hotkey', keysOrOpts || {}),
  scroll: (opts) => rpc('scroll', opts || {}),
  drag: (opts) => rpc('drag', opts || {}),
  moveCursor: (opts) => rpc('move_cursor', opts || {}),
  getScreenSize: () => rpc('get_screen_size', {}),
  getCursorPosition: () => rpc('get_cursor_position', {}),
  setWindowFrame: (opts) => rpc('set_window_frame', opts || {}),
  clipboardRead: (opts) => rpc('clipboard_read', opts || {}),
  clipboardWrite: (opts) => rpc('clipboard_write', opts || {}),
  bringToFront: (opts) => rpc('bring_to_front', opts || {}),
  verifyState: (opts) => rpc('verify_state', opts || {}),
  zoom: (opts) => rpc('zoom', opts || {}),
  invokeMenu: (opts) => rpc('invoke_menu', opts || {}),
  runSteps: (stepsOrOpts, extra) => Array.isArray(stepsOrOpts)
    ? rpc('run_steps', { steps: stepsOrOpts, ...(extra || {}) })
    : rpc('run_steps', stepsOrOpts || {}),
  getApp: async (query) => {
    const listed = await rpc('list_apps', {});
    const apps = Array.isArray(listed?.apps) ? listed.apps : Array.isArray(listed) ? listed : [];
    const needle = String(query || '').trim().toLowerCase();
    const matched = apps.find((a) => {
      const name = String(a?.name || '').toLowerCase();
      const bid = String(a?.bundle_id || a?.bundleId || '').toLowerCase();
      return (bid && bid === needle) || (name && (name === needle || name.includes(needle))) || (bid && bid.includes(needle));
    });
    if (!matched) throw new Error('Application not found: ' + query);
    return makeAppHandle(matched);
  },
  call: (tool, args) => rpc(String(tool), args || {}),
  sleep: (ms) => new Promise((resolve) => {
    const bounded = Math.max(0, Math.min(MAX_SLEEP_MS, Math.floor(Number(ms) || 0)));
    setTimeout(resolve, bounded);
  })
});

function sanitizeForJson(value, depth = 0) {
  if (depth > 6) return '[max-depth]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.slice(0, 100).map((item) => sanitizeForJson(item, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value).slice(0, 80)) {
      if (typeof v === 'function') continue;
      out[k] = sanitizeForJson(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

let context = null;

function createPersistentContext() {
  const sandbox = Object.create(null);
  sandbox.state = Object.create(null);
  sandbox.cua = cuaApi;
  sandbox.sleep = cuaApi.sleep;
  sandbox.inspect = (...values) => {
    if (!activeRun) return;
    for (const v of values) {
      if (activeRun.inspected.length < 32) {
        activeRun.inspected.push(sanitizeForJson(v));
      }
    }
  };
  sandbox.console = Object.freeze({
    log: (...args) => {
      if (activeRun && activeRun.logs.length < 80) {
        activeRun.logs.push(args.map((a) => typeof a === 'string' ? a : JSON.stringify(sanitizeForJson(a))).join(' ').slice(0, 1000));
      }
    },
    warn: (...args) => {
      if (activeRun && activeRun.logs.length < 80) {
        activeRun.logs.push('[warn] ' + args.map((a) => typeof a === 'string' ? a : JSON.stringify(sanitizeForJson(a))).join(' ').slice(0, 1000));
      }
    }
  });
  sandbox.JSON = JSON;
  sandbox.Math = Math;
  sandbox.Date = Date;
  sandbox.Array = Array;
  sandbox.Object = Object;
  sandbox.String = String;
  sandbox.Number = Number;
  sandbox.Boolean = Boolean;
  sandbox.RegExp = RegExp;
  sandbox.Map = Map;
  sandbox.Set = Set;
  sandbox.Promise = Promise;
  sandbox.Error = Error;
  context = vm.createContext(sandbox, { codeGeneration: { strings: false, wasm: false } });
}

createPersistentContext();

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', async (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.type === 'rpc_result') {
    const waiter = pendingRpc.get(msg.id);
    if (!waiter) return;
    pendingRpc.delete(msg.id);
    if (msg.ok) waiter.resolve(msg.result);
    else waiter.reject(new Error(msg.error || 'CUA driver call failed'));
    return;
  }
  if (msg.type === 'reset') {
    createPersistentContext();
    send({ type: 'reset_done', id: msg.id });
    return;
  }
  if (msg.type === 'run') {
    const runId = msg.id;
    activeRun = {
      id: runId,
      rpcCalls: 0,
      maxRpcCalls: msg.maxRpcCalls || 80,
      inspected: [],
      logs: []
    };
    try {
      const wrapped = '(async () => { "use strict";\n' + msg.code + '\n})()';
      const script = new vm.Script(wrapped, { filename: 'cua_run_code.js' });
      const value = await script.runInContext(context, { timeout: msg.syncTimeoutMs || 5000, breakOnSigint: true });
      send({
        type: 'run_done',
        id: runId,
        ok: true,
        value: sanitizeForJson(value),
        inspected: activeRun.inspected,
        logs: activeRun.logs,
        rpcCalls: activeRun.rpcCalls
      });
    } catch (err) {
      send({
        type: 'run_done',
        id: runId,
        ok: false,
        inspected: activeRun.inspected,
        logs: activeRun.logs,
        rpcCalls: activeRun.rpcCalls,
        error: err && err.message ? String(err.message).slice(0, 2000) : String(err)
      });
    } finally {
      activeRun = null;
    }
  }
});
`

type WorkerEntry = {
  child: ChildProcess
  buffer: string
  idleTimer?: ReturnType<typeof setTimeout>
  busy: boolean
  activeRun?: {
    id: number
    rpcHandler: CuaSandboxRpcHandler
    collectedImages: ToolResultImageRef[]
    resolve: (result: CuaCodeRunResult) => void
    timer: ReturnType<typeof setTimeout>
    cleanupAbort: () => void
  }
}

export class CuaCodeSandboxManager {
  private readonly workers = new Map<string, WorkerEntry>()
  private runSeq = 0
  private closed = false

  async run(input: {
    threadId: string
    code: string
    timeoutMs?: number
    maxRpcCalls?: number
    signal?: AbortSignal
    rpcHandler: CuaSandboxRpcHandler
  }): Promise<CuaCodeRunResult> {
    if (this.closed) {
      return { ok: false, inspected: [], logs: [], rpcCalls: 0, images: [], code: 'cua_sandbox_closed', error: 'CUA code sandbox is shut down.' }
    }
    const code = input.code.trim()
    if (!code) {
      return { ok: false, inspected: [], logs: [], rpcCalls: 0, images: [], code: 'cua_code_empty', error: 'Script code is required.' }
    }
    if (Buffer.byteLength(code, 'utf8') > MAX_SCRIPT_BYTES) {
      return { ok: false, inspected: [], logs: [], rpcCalls: 0, images: [], code: 'cua_code_too_large', error: `Script exceeds ${MAX_SCRIPT_BYTES} bytes.` }
    }
    if (input.signal?.aborted) {
      return { ok: false, inspected: [], logs: [], rpcCalls: 0, images: [], code: 'cua_code_aborted', error: 'Execution aborted before start.' }
    }

    const worker = this.ensureWorker(input.threadId)
    if (worker.busy) {
      return { ok: false, inspected: [], logs: [], rpcCalls: 0, images: [], code: 'cua_sandbox_busy', error: 'Another cua_run_code execution is already running in this thread.' }
    }
    if (worker.idleTimer) {
      clearTimeout(worker.idleTimer)
      worker.idleTimer = undefined
    }

    const timeoutMs = Math.max(1_000, Math.min(MAX_TIMEOUT_MS, Math.floor(input.timeoutMs ?? DEFAULT_TIMEOUT_MS)))
    const maxRpcCalls = Math.max(1, Math.min(MAX_RPC_CALLS, Math.floor(input.maxRpcCalls ?? DEFAULT_MAX_RPC_CALLS)))
    const runId = ++this.runSeq

    return await new Promise<CuaCodeRunResult>((resolve) => {
      worker.busy = true
      const finish = (result: CuaCodeRunResult) => {
        if (worker.activeRun?.id !== runId) return
        clearTimeout(worker.activeRun.timer)
        worker.activeRun.cleanupAbort()
        worker.activeRun = undefined
        worker.busy = false
        this.scheduleIdleReap(input.threadId, worker)
        resolve(result)
      }

      const onAbort = () => {
        const images = worker.activeRun?.collectedImages ?? []
        this.killWorker(input.threadId)
        resolve({
          ok: false,
          inspected: [],
          logs: [],
          rpcCalls: 0,
          images,
          code: 'cua_code_aborted',
          error: 'CUA script execution was stopped by user or abort signal.'
        })
      }
      input.signal?.addEventListener('abort', onAbort, { once: true })
      const cleanupAbort = () => input.signal?.removeEventListener('abort', onAbort)

      const timer = setTimeout(() => {
        const images = worker.activeRun?.collectedImages ?? []
        this.killWorker(input.threadId)
        resolve({
          ok: false,
          inspected: [],
          logs: [],
          rpcCalls: 0,
          images,
          code: 'cua_code_timeout',
          error: `CUA script timed out after ${timeoutMs}ms.`
        })
      }, timeoutMs)

      worker.activeRun = {
        id: runId,
        rpcHandler: input.rpcHandler,
        collectedImages: [],
        resolve: finish,
        timer,
        cleanupAbort
      }

      try {
        worker.child.stdin?.write(
          JSON.stringify({
            type: 'run',
            id: runId,
            code,
            maxRpcCalls,
            syncTimeoutMs: Math.min(10_000, timeoutMs)
          }) + '\n'
        )
      } catch (error) {
        this.killWorker(input.threadId)
        resolve({
          ok: false,
          inspected: [],
          logs: [],
          rpcCalls: 0,
          images: [],
          code: 'cua_sandbox_write_failed',
          error: error instanceof Error ? error.message : String(error)
        })
      }
    })
  }

  reset(threadId: string): boolean {
    if (!this.workers.has(threadId)) return false
    this.killWorker(threadId)
    return true
  }

  abortThread(threadId: string): void {
    this.killWorker(threadId)
  }

  abortAll(): void {
    for (const threadId of [...this.workers.keys()]) {
      this.killWorker(threadId)
    }
  }

  close(): void {
    this.closed = true
    this.abortAll()
  }

  private ensureWorker(threadId: string): WorkerEntry {
    const existing = this.workers.get(threadId)
    if (existing && existing.child.exitCode === null && !existing.child.killed) {
      return existing
    }
    const child = spawn(
      process.execPath,
      [`--max-old-space-size=${MEMORY_MIB}`, '-e', WORKER_SCRIPT],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ELECTRON_RUN_AS_NODE: '1' },
        windowsHide: true
      }
    )
    const entry: WorkerEntry = {
      child,
      buffer: '',
      busy: false
    }
    this.workers.set(threadId, entry)

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      entry.buffer += chunk
      if (Buffer.byteLength(entry.buffer, 'utf8') > MAX_LINE_BYTES) {
        const active = entry.activeRun
        this.killWorker(threadId)
        active?.resolve({
          ok: false,
          inspected: [],
          logs: [],
          rpcCalls: 0,
          images: active.collectedImages,
          code: 'cua_sandbox_protocol_limit',
          error: 'CUA script exceeded protocol output limit.'
        })
        return
      }
      let newlineIdx: number
      while ((newlineIdx = entry.buffer.indexOf('\n')) >= 0) {
        const line = entry.buffer.slice(0, newlineIdx)
        entry.buffer = entry.buffer.slice(newlineIdx + 1)
        if (!line.trim()) continue
        this.handleWorkerLine(threadId, entry, line)
      }
    })

    child.on('exit', () => {
      if (this.workers.get(threadId) === entry) {
        this.workers.delete(threadId)
      }
      if (entry.idleTimer) clearTimeout(entry.idleTimer)
      const active = entry.activeRun
      if (active) {
        clearTimeout(active.timer)
        active.cleanupAbort()
        entry.activeRun = undefined
        entry.busy = false
        active.resolve({
          ok: false,
          inspected: [],
          logs: [],
          rpcCalls: 0,
          images: active.collectedImages,
          code: 'cua_sandbox_exited',
          error: 'CUA script sandbox exited unexpectedly.'
        })
      }
    })

    return entry
  }

  private handleWorkerLine(threadId: string, entry: WorkerEntry, line: string): void {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(line) as Record<string, unknown>
    } catch {
      return
    }
    const active = entry.activeRun
    if (!active) return

    if (msg.type === 'rpc' && msg.runId === active.id) {
      const rpcId = msg.id
      const method = typeof msg.method === 'string' ? msg.method : ''
      const params = msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params)
        ? (msg.params as Record<string, unknown>)
        : {}
      void active.rpcHandler(method, params).then(
        (res) => {
          if (res.images?.length) {
            for (const img of res.images) {
              if (active.collectedImages.length < 8) active.collectedImages.push(img)
            }
          }
          if (entry.activeRun?.id === active.id && entry.child.exitCode === null) {
            entry.child.stdin?.write(JSON.stringify({ type: 'rpc_result', id: rpcId, ok: true, result: res.result }) + '\n')
          }
        },
        (err) => {
          if (entry.activeRun?.id === active.id && entry.child.exitCode === null) {
            entry.child.stdin?.write(JSON.stringify({
              type: 'rpc_result',
              id: rpcId,
              ok: false,
              error: err instanceof Error ? err.message : String(err)
            }) + '\n')
          }
        }
      )
      return
    }

    if (msg.type === 'run_done' && msg.id === active.id) {
      active.resolve({
        ok: msg.ok === true,
        ...(msg.value !== undefined ? { value: msg.value } : {}),
        inspected: Array.isArray(msg.inspected) ? msg.inspected : [],
        logs: Array.isArray(msg.logs) ? (msg.logs as string[]) : [],
        rpcCalls: typeof msg.rpcCalls === 'number' ? msg.rpcCalls : 0,
        images: active.collectedImages,
        ...(typeof msg.error === 'string' ? { error: msg.error, code: 'cua_code_runtime_error' } : {})
      })
    }
  }

  private scheduleIdleReap(threadId: string, entry: WorkerEntry): void {
    if (entry.idleTimer) clearTimeout(entry.idleTimer)
    entry.idleTimer = setTimeout(() => {
      if (!entry.busy && this.workers.get(threadId) === entry) {
        this.killWorker(threadId)
      }
    }, IDLE_TTL_MS)
    entry.idleTimer.unref()
  }

  private killWorker(threadId: string): void {
    const entry = this.workers.get(threadId)
    if (!entry) return
    this.workers.delete(threadId)
    if (entry.idleTimer) clearTimeout(entry.idleTimer)
    if (entry.activeRun) {
      clearTimeout(entry.activeRun.timer)
      entry.activeRun.cleanupAbort()
      entry.activeRun = undefined
    }
    entry.busy = false
    try {
      entry.child.stdin?.destroy()
      if (!entry.child.killed && entry.child.exitCode === null) {
        entry.child.kill('SIGKILL')
      }
    } catch { /* best-effort teardown */ }
  }
}
