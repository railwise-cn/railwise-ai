import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { existsSync, readdirSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = resolve(__dirname, '../..')

const INTERACTIVE_AX_ROLES = new Set([
  'button',
  'combobox',
  'listbox',
  'textbox',
  'searchbox',
  'switch',
  'checkbox',
  'radio',
  'slider',
  'spinbutton',
  'menuitem',
  'menuitemradio',
  'menuitemcheckbox',
  'tab',
  'link'
])

/**
 * Resolve a macOS .app bundle or direct executable path to the runnable binary.
 */
export function resolvePackagedExecutable(explicitAppPath) {
  const candidates = []
  if (explicitAppPath) candidates.push(resolve(explicitAppPath))
  if (process.env.RAILWISE_CUA_APP) candidates.push(resolve(process.env.RAILWISE_CUA_APP))
  candidates.push(
    join(REPO_ROOT, 'release/mac-arm64/RailWise AI.app/Contents/MacOS/RailWise AI'),
    join(REPO_ROOT, 'release/mac/RailWise AI.app/Contents/MacOS/RailWise AI'),
    join(REPO_ROOT, 'dist/mac-arm64/RailWise AI.app/Contents/MacOS/RailWise AI'),
    '/Applications/RailWise AI.app/Contents/MacOS/RailWise AI'
  )

  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue
    if (candidate.endsWith('.app')) {
      const macOsDir = join(candidate, 'Contents', 'MacOS')
      if (existsSync(macOsDir)) {
        const entries = readdirSync(macOsDir).filter((name) => !name.startsWith('.'))
        if (entries.length > 0) return join(macOsDir, entries[0])
      }
      continue
    }
    return candidate
  }

  throw new Error(
    `Could not locate packaged RailWise AI executable. Pass --app <path> or set RAILWISE_CUA_APP. Checked: ${candidates.join(', ')}`
  )
}

async function reserveLocalPort() {
  const server = createServer()
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(0, '127.0.0.1', resolveListen)
  })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  await new Promise((resolveClose, rejectClose) => {
    server.close((err) => (err ? rejectClose(err) : resolveClose()))
  })
  return port
}

function buildCandidateEnvironment(root, profile, workspace) {
  const home = join(root, 'home')
  const cache = join(root, 'cache')
  const logs = join(root, 'logs')
  const runtime = join(root, 'runtime')
  return {
    PATH: process.env.PATH ?? '/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin',
    HOME: home,
    XDG_CONFIG_HOME: home,
    XDG_CACHE_HOME: cache,
    TMPDIR: root,
    LANG: 'zh_CN.UTF-8',
    WORKWISE_CANDIDATE: '1',
    WORKWISE_CANDIDATE_ROOT: root,
    WORKWISE_CANDIDATE_USER_DATA: profile,
    WORKWISE_CANDIDATE_CACHE: cache,
    WORKWISE_CANDIDATE_LOGS: logs,
    WORKWISE_CANDIDATE_HOME: home,
    WORKWISE_TOOLS_ROOT: join(home, '.workwise', 'tools'),
    WORKWISE_CANDIDATE_OUTBOUND_DISABLED: '1',
    WORKWISE_CANDIDATE_INBOUND_DISABLED: '1',
    WORKWISE_CANDIDATE_CREDENTIAL_ACCESS: '0',
    RAILWISE_QA_WORKSPACE: workspace,
    RAILWISE_QA_RUNTIME: runtime
  }
}

async function connectCdpSocket(wsUrl, timeoutMs = 15_000) {
  const socket = new WebSocket(wsUrl)
  await new Promise((resolveOpen, rejectOpen) => {
    const timer = setTimeout(() => rejectOpen(new Error(`CDP WebSocket connect timed out (${wsUrl})`)), timeoutMs)
    socket.addEventListener('open', () => { clearTimeout(timer); resolveOpen() }, { once: true })
    socket.addEventListener('error', () => { clearTimeout(timer); rejectOpen(new Error(`CDP WebSocket error (${wsUrl})`)) }, { once: true })
  })

  let nextId = 0
  const pending = new Map()
  socket.addEventListener('message', (event) => {
    const payload = JSON.parse(String(event.data))
    if (!payload.id) return
    const waiter = pending.get(payload.id)
    if (!waiter) return
    pending.delete(payload.id)
    clearTimeout(waiter.timer)
    if (payload.error) waiter.reject(new Error(`${waiter.method}: ${payload.error.message}`))
    else waiter.resolve(payload.result)
  })
  socket.addEventListener('close', () => {
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer)
      waiter.reject(new Error('CDP WebSocket closed unexpectedly'))
    }
    pending.clear()
  })

  const send = (method, params = {}, callTimeoutMs = 30_000) => new Promise((resolveCall, rejectCall) => {
    const id = ++nextId
    const timer = setTimeout(() => {
      pending.delete(id)
      rejectCall(new Error(`CDP ${method} timed out after ${callTimeoutMs}ms`))
    }, callTimeoutMs)
    pending.set(id, { resolve: resolveCall, reject: rejectCall, timer, method })
    socket.send(JSON.stringify({ id, method, params }))
  })

  const evaluate = async (expression, callTimeoutMs = 30_000) => {
    const response = await send(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true },
      callTimeoutMs
    )
    if (response.exceptionDetails) {
      const desc = response.exceptionDetails.exception?.description || response.exceptionDetails.text || 'Runtime.evaluate failed'
      throw new Error(desc)
    }
    return response.result?.value
  }

  return {
    send,
    evaluate,
    close: () => {
      try { socket.close() } catch { /* ignore */ }
    }
  }
}

async function discoverRendererWsUrl(profile, getLog, deadlineMs) {
  while (Date.now() < deadlineMs) {
    const log = getLog()
    const portFromLog = log.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//)?.[1]
    const portFromFile = await readFile(join(profile, 'DevToolsActivePort'), 'utf8')
      .then((text) => text.split('\n')[0]?.trim() ?? '')
      .catch(() => '')
    const port = portFromLog || portFromFile
    if (/^\d+$/.test(port)) {
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) })
        .then((res) => res.json())
        .catch(() => [])
      const page = Array.isArray(targets)
        ? targets.find((target) =>
            target.type === 'page' &&
            typeof target.webSocketDebuggerUrl === 'string' &&
            target.webSocketDebuggerUrl.startsWith(`ws://127.0.0.1:${port}/`) &&
            !String(target.url ?? '').includes('splash')
          )
        : null
      if (page?.webSocketDebuggerUrl) {
        return page.webSocketDebuggerUrl
      }
    }
    await wait(150)
  }
  throw new Error('Timed out waiting for packaged RailWise AI renderer DevTools target.')
}

export class RailWiseCuaDriver {
  constructor(options = {}) {
    this.options = options
    this.executable = resolvePackagedExecutable(options.appPath)
    this.root = null
    this.profile = null
    this.workspace = null
    this.downloads = null
    this.child = null
    this.cdp = null
    this.launchLog = ''
    this.closed = false
    this.auditResults = []
    this.screenshots = []
  }

  async launch() {
    // macOS `os.tmpdir()` points to `/var/folders/.../T`, which the app intentionally
    // filters out via `isInternalTemporaryWorkspace()`; use `/private/tmp` on macOS.
    const baseTmp = process.platform === 'darwin' ? '/private/tmp' : tmpdir()
    this.root = await realpath(await mkdtemp(join(baseTmp, 'railwise-cua-')))
    this.profile = join(this.root, 'profile')
    this.workspace = join(this.root, 'workspace')
    this.downloads = join(this.root, 'downloads')
    const home = join(this.root, 'home')
    const cache = join(this.root, 'cache')
    const logs = join(this.root, 'logs')
    const runtime = join(this.root, 'runtime')

    await Promise.all(
      [this.profile, this.workspace, this.downloads, home, cache, logs, runtime].map((dir) =>
        mkdir(dir, { recursive: true })
      )
    )

    // Pre-seed workspace files requested by scenario
    if (this.options.seedFiles && typeof this.options.seedFiles === 'object') {
      for (const [relPath, content] of Object.entries(this.options.seedFiles)) {
        const fullPath = join(this.workspace, relPath)
        await mkdir(dirname(fullPath), { recursive: true })
        await writeFile(fullPath, content, 'utf8')
      }
    }

    const locale = this.options.locale ?? 'zh'
    const theme = this.options.theme ?? 'light'
    const kunPort = await reserveLocalPort()
    const patch = this.options.settingsPatch ?? {}
    const settings = {
      schema: 'workwise.settings',
      version: 2,
      revision: 1,
      locale,
      theme,
      workspaceRoot: this.workspace,
      appBehavior: { closeToTray: false, startMinimized: false, openAtLogin: false },
      ...patch,
      write: {
        defaultWorkspaceRoot: this.workspace,
        activeWorkspaceRoot: this.workspace,
        workspaces: [this.workspace],
        ...(patch.write ?? {})
      },
      agents: {
        ...(patch.agents ?? {}),
        kun: {
          autoStart: true,
          dataDir: runtime,
          port: kunPort,
          baseUrl: 'https://api.deepseek.com',
          providerId: 'deepseek',
          model: 'deepseek-flash',
          ...(patch.agents?.kun ?? {})
        }
      }
    }
    await writeFile(join(this.profile, 'workwise-settings.json'), JSON.stringify(settings, null, 2), 'utf8')

    const env = buildCandidateEnvironment(this.root, this.profile, this.workspace)
    const args = [
      `--user-data-dir=${this.profile}`,
      '--remote-debugging-port=0',
      '--remote-debugging-address=127.0.0.1',
      `--lang=${locale === 'en' ? 'en-US' : 'zh-CN'}`
    ]

    this.child = spawn(this.executable, args, {
      cwd: this.root,
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    })

    for (const stream of [this.child.stdout, this.child.stderr]) {
      stream?.on('data', (chunk) => {
        this.launchLog = (this.launchLog + String(chunk)).slice(-8000)
      })
    }

    const startupTimeoutMs = this.options.startupTimeoutMs ?? 60_000
    const wsUrl = await discoverRendererWsUrl(
      this.profile,
      () => this.launchLog,
      Date.now() + startupTimeoutMs
    )
    this.cdp = await connectCdpSocket(wsUrl)
    await this.cdp.send('Page.enable')
    await this.cdp.send('DOM.enable')
    await this.cdp.send('Accessibility.enable')

    // Wait for main workbench shell / primary nav to mount
    await this.waitFor(
      `Boolean(document.querySelector('[data-testid="nav-settings"]') || document.querySelector('[data-testid="nav-mode-engineering"]'))`,
      'RailWise AI main workbench navigation',
      startupTimeoutMs
    )
    await this.waitUntilSettled()
    return this
  }

  async evaluate(expression, timeoutMs = 30_000) {
    assert.ok(this.cdp, 'CDP session is not connected')
    return this.cdp.evaluate(expression, timeoutMs)
  }

  async waitFor(expression, label, timeoutMs = 20_000, pollMs = 120) {
    const deadline = Date.now() + timeoutMs
    let lastError = null
    while (Date.now() < deadline) {
      try {
        const value = await this.evaluate(expression, Math.min(5000, Math.max(500, deadline - Date.now())))
        if (value) return value
      } catch (error) {
        lastError = error
      }
      await wait(pollMs)
    }
    throw new Error(
      `Timed out waiting for ${label} after ${timeoutMs}ms${lastError ? ` (last error: ${lastError.message})` : ''}`
    )
  }

  /**
   * Wait until active spinners finish and DOM text/structure stabilizes.
   */
  async waitUntilSettled({ timeoutMs = 15_000, quietMs = 350 } = {}) {
    const deadline = Date.now() + timeoutMs
    let lastSignature = ''
    let stableSince = Date.now()
    while (Date.now() < deadline) {
      const snapshot = await this.evaluate(`(() => {
        const spinners = [...document.querySelectorAll('.animate-spin')]
          .filter((el) => el.getClientRects().length > 0 && !el.closest('[aria-hidden="true"]')).length;
        const buttons = document.querySelectorAll('button').length;
        const textLen = (document.body?.innerText ?? '').length;
        return { spinners, sig: buttons + ':' + textLen };
      })()`, 5000).catch(() => ({ spinners: 1, sig: '' }))

      if (snapshot.spinners === 0 && snapshot.sig === lastSignature && lastSignature !== '') {
        if (Date.now() - stableSince >= quietMs) return true
      } else {
        lastSignature = snapshot.sig
        stableSince = Date.now()
      }
      await wait(100)
    }
    return false
  }

  async dispatchClickAt(x, y) {
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' })
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
  }

  async clickByTestId(testId, { timeoutMs = 15_000 } = {}) {
    const point = await this.waitFor(`(() => {
      const el = document.querySelector('[data-testid=${JSON.stringify(testId)}]');
      if (!el || !el.getClientRects().length) return null;
      if (el instanceof HTMLButtonElement && el.disabled) return null;
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`, `element [data-testid="${testId}"]`, timeoutMs)
    await this.dispatchClickAt(point.x, point.y)
    await wait(120)
    return point
  }

  async clickByText(text, { selector = 'button, [role="tab"], [role="button"]', exact = false, timeoutMs = 15_000 } = {}) {
    const point = await this.waitFor(`(() => {
      const target = ${JSON.stringify(text)};
      const exactMatch = ${JSON.stringify(exact)};
      const nodes = [...document.querySelectorAll(${JSON.stringify(selector)})];
      const match = nodes.find((el) => {
        if (!el.getClientRects().length) return false;
        if (el instanceof HTMLButtonElement && el.disabled) return false;
        const label = (el.getAttribute('aria-label') || el.textContent || '').trim();
        const visible = (el.textContent || '').trim();
        return exactMatch
          ? visible === target || label === target
          : visible.includes(target) || label.includes(target);
      });
      if (!match) return null;
      match.scrollIntoView({ block: 'center', inline: 'nearest' });
      const rect = match.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`, `element matching text "${text}"`, timeoutMs)
    await this.dispatchClickAt(point.x, point.y)
    await wait(120)
    return point
  }

  /**
   * Open an AccessibleSelect combobox by data-testid, verify its DOM listbox renders,
   * and select an option by data-value or visible label.
   */
  async selectComboboxOption(testId, optionValueOrLabel, { timeoutMs = 15_000 } = {}) {
    await this.clickByTestId(testId, { timeoutMs })
    const optionPoint = await this.waitFor(`(() => {
      const trigger = document.querySelector('[data-testid=${JSON.stringify(testId)}]');
      if (!trigger || trigger.getAttribute('aria-expanded') !== 'true') return null;
      const controlsId = trigger.getAttribute('aria-controls');
      const listbox = controlsId ? document.getElementById(controlsId) : document.querySelector('[role="listbox"]');
      if (!listbox || !listbox.getClientRects().length) return null;
      const needle = ${JSON.stringify(optionValueOrLabel)};
      const options = [...listbox.querySelectorAll('[role="option"]')];
      const opt = options.find((el) =>
        el.getAttribute('data-value') === needle || (el.textContent || '').trim().includes(needle)
      );
      if (!opt || !opt.getClientRects().length) return null;
      opt.scrollIntoView({ block: 'nearest' });
      const rect = opt.getBoundingClientRect();
      return {
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
        value: opt.getAttribute('data-value'),
        label: (opt.textContent || '').trim()
      };
    })()`, `combobox "${testId}" option "${optionValueOrLabel}"`, timeoutMs)

    await this.dispatchClickAt(optionPoint.x, optionPoint.y)
    await this.waitFor(`(() => {
      const trigger = document.querySelector('[data-testid=${JSON.stringify(testId)}]');
      return trigger && trigger.getAttribute('aria-expanded') === 'false';
    })()`, `combobox "${testId}" to close after selection`, 5000)

    const selectedValue = await this.evaluate(
      `document.querySelector('[data-testid=${JSON.stringify(testId)}]')?.getAttribute('data-value') ?? null`
    )
    return { selectedValue, option: optionPoint }
  }

  /**
   * Queue a one-shot non-blocking open/save dialog path via the candidate-only preload hook.
   */
  async queueNextFileDialog(payload) {
    const result = await this.evaluate(`(async () => {
      if (typeof window.workwise?.cuaSetNextDialogPaths !== 'function') {
        return { ok: false, error: 'cuaSetNextDialogPaths is unavailable (ensure WORKWISE_CANDIDATE=1)' };
      }
      return window.workwise.cuaSetNextDialogPaths(${JSON.stringify(payload)});
    })()`)
    assert.equal(result?.ok, true, `Failed to queue candidate file dialog path: ${JSON.stringify(result)}`)
    return result
  }

  /**
   * Attach one or more real files to an <input type="file"> using CDP DOM.setFileInputFiles.
   */
  async uploadFileToInput(selector, filePaths, { timeoutMs = 15_000 } = {}) {
    const resolvedPaths = (Array.isArray(filePaths) ? filePaths : [filePaths]).map((p) => resolve(p))
    for (const filePath of resolvedPaths) {
      assert.ok(existsSync(filePath), `Fixture file not found: ${filePath}`)
    }
    await this.waitFor(`Boolean(document.querySelector(${JSON.stringify(selector)}))`, `file input ${selector}`, timeoutMs)
    const { root } = await this.cdp.send('DOM.getDocument', { depth: -1 })
    const { nodeId } = await this.cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector })
    assert.ok(nodeId > 0, `Could not resolve DOM node for file input: ${selector}`)
    await this.cdp.send('DOM.setFileInputFiles', { nodeId, files: resolvedPaths })
    await wait(250)
    return resolvedPaths
  }

  /**
   * Audit both the Chromium Accessibility Tree (AX) and live DOM controls for a view.
   * Enforces the zero-unnamed interactive AX gate by default.
   */
  async auditAccessibility(viewName, { enforceZeroUnnamed = true, allowNativeSelects = false } = {}) {
    await this.waitUntilSettled({ timeoutMs: 8000, quietMs: 250 })
    const { nodes = [] } = await this.cdp.send('Accessibility.getFullAXTree', {})
    const interactiveAxNodes = []
    const unnamedInteractiveAxNodes = []

    for (const node of nodes) {
      if (node.ignored) continue
      const role = node.role?.value ?? ''
      if (!INTERACTIVE_AX_ROLES.has(role)) continue
      const name = String(node.name?.value ?? '').trim()
      interactiveAxNodes.push({ role, name, nodeId: node.nodeId })
      if (!name) {
        unnamedInteractiveAxNodes.push({
          role,
          nodeId: node.nodeId,
          backendDOMNodeId: node.backendDOMNodeId ?? null,
          description: node.description?.value ?? ''
        })
      }
    }

    const domAudit = await this.evaluate(`(() => {
      const visible = (el) => {
        if (!el.getClientRects().length) return false;
        const style = getComputedStyle(el);
        return style.visibility !== 'hidden' && style.display !== 'none';
      };
      const nativeSelects = [...document.querySelectorAll('select')].filter(visible).map((el) => ({
        name: el.getAttribute('aria-label') || el.name || '',
        options: el.options.length
      }));
      const buttons = [...document.querySelectorAll('button')].filter(visible);
      const emptyDomButtons = buttons.filter((btn) => {
        const label = (btn.getAttribute('aria-label') || btn.textContent || btn.getAttribute('title') || '').trim();
        return !label;
      }).map((btn) => ({ testId: btn.getAttribute('data-testid') || '', className: btn.className.slice(0, 80) }));
      const labelCounts = {};
      for (const btn of buttons) {
        const label = (btn.getAttribute('aria-label') || btn.textContent || '').trim();
        if (!label) continue;
        labelCounts[label] = (labelCounts[label] || 0) + 1;
      }
      const duplicateButtonLabels = Object.fromEntries(
        Object.entries(labelCounts).filter(([, count]) => count > 1)
      );
      const rawRefreshButtons = buttons
        .filter((btn) => (btn.textContent || '').trim() === 'refresh')
        .map((btn) => btn.getAttribute('data-testid') || btn.className.slice(0, 60));
      return {
        nativeSelectCount: nativeSelects.length,
        nativeSelects,
        emptyDomButtonCount: emptyDomButtons.length,
        emptyDomButtons,
        duplicateButtonLabels,
        rawRefreshButtons
      };
    })()`)

    const report = {
      viewName,
      interactiveAxCount: interactiveAxNodes.length,
      unnamedInteractiveAxCount: unnamedInteractiveAxNodes.length,
      unnamedInteractiveAxNodes,
      ...domAudit
    }
    this.auditResults.push(report)

    if (enforceZeroUnnamed && report.unnamedInteractiveAxCount > 0) {
      throw new Error(
        `AX gate failed in "${viewName}": found ${report.unnamedInteractiveAxCount} unnamed interactive AX node(s): ${JSON.stringify(unnamedInteractiveAxNodes.slice(0, 10))}`
      )
    }
    if (!allowNativeSelects && report.nativeSelectCount > 0) {
      throw new Error(
        `Native <select> gate failed in "${viewName}": found ${report.nativeSelectCount} native <select> element(s): ${JSON.stringify(report.nativeSelects)}`
      )
    }
    return report
  }

  async captureScreenshot(name) {
    if (!this.options.outputDir || !this.cdp) return null
    const safeName = `${name.replace(/[^a-z0-9._-]+/gi, '-')}.png`
    const targetPath = join(this.options.outputDir, 'screenshots', safeName)
    await mkdir(dirname(targetPath), { recursive: true })
    const { data } = await this.cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
    await writeFile(targetPath, Buffer.from(data, 'base64'))
    this.screenshots.push(targetPath)
    return targetPath
  }

  async close() {
    if (this.closed) return
    this.closed = true
    if (this.cdp) {
      this.cdp.close()
      this.cdp = null
    }
    if (this.child && this.child.exitCode === null && this.child.signalCode === null) {
      try {
        this.child.kill('SIGTERM')
      } catch { /* ignore */ }
      const deadline = Date.now() + 8_000
      while (this.child.exitCode === null && this.child.signalCode === null && Date.now() < deadline) {
        await wait(100)
      }
      if (this.child.exitCode === null && this.child.signalCode === null) {
        try {
          this.child.kill('SIGKILL')
        } catch { /* ignore */ }
      }
    }
    if (this.root && !this.options.keepTemp) {
      await rm(this.root, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}

/**
 * Run a CUA scenario callback against a fresh isolated WORKWISE_CANDIDATE=1 instance,
 * always cleaning up child processes and temporary directories in finally.
 */
export async function withCuaDriver(options, callback) {
  const driver = new RailWiseCuaDriver(options)
  try {
    await driver.launch()
    const result = await callback(driver)
    return {
      ...result,
      audits: driver.auditResults,
      screenshots: driver.screenshots.map((p) => basename(p))
    }
  } finally {
    await driver.close()
  }
}

export function parseCliArgs(argv = process.argv.slice(2)) {
  const parsed = {
    appPath: undefined,
    outputDir: join(REPO_ROOT, 'out', 'cua-reports'),
    only: undefined,
    screenshots: false,
    keepTemp: false
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--app' && argv[i + 1]) {
      parsed.appPath = argv[++i]
    } else if (arg === '--out' && argv[i + 1]) {
      parsed.outputDir = resolve(argv[++i])
    } else if (arg === '--only' && argv[i + 1]) {
      parsed.only = argv[++i]
    } else if (arg === '--screenshots') {
      parsed.screenshots = true
    } else if (arg === '--keep-temp') {
      parsed.keepTemp = true
    }
  }
  return parsed
}
