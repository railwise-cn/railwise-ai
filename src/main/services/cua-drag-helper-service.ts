import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { BrowserWindow } from 'electron'
import type { CuaDriverPermissionPane, ManagedCuaDriverStatus } from '../../shared/managed-cua-driver'
import type { CuaDragHelperState } from '../../preload/cua-drag-helper'
import workwiseDockPng from '../../asset/img/workwise_dock.png?url'
import type { ManagedCuaDriverService } from './managed-cua-driver-service'

const HELPER_WIDTH = 344
const HELPER_HEIGHT = 304
const HELPER_MARGIN_RIGHT = 24
const HELPER_MARGIN_TOP = 84
const POLL_INTERVAL_MS = 900

const HELPER_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="color-scheme" content="light dark" />
<style>
  :root {
    --bg: #ffffff;
    --surface: #f4f6fa;
    --border: #dfe4ee;
    --ink: #0f172a;
    --muted: #526075;
    --accent: #2563eb;
    --accent-soft: rgba(37, 99, 235, 0.10);
    --ok: #059669;
    --ok-soft: rgba(5, 150, 105, 0.12);
    --warn: #d97706;
    --warn-soft: rgba(217, 119, 6, 0.12);
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #161b22;
      --surface: #1f2631;
      --border: #303949;
      --ink: #f1f5f9;
      --muted: #94a3b8;
      --accent: #3b82f6;
      --accent-soft: rgba(59, 130, 246, 0.16);
      --ok: #34d399;
      --ok-soft: rgba(52, 211, 153, 0.16);
      --warn: #fbbf24;
      --warn-soft: rgba(251, 191, 36, 0.14);
    }
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden;
    background: var(--bg); color: var(--ink);
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", sans-serif;
    -webkit-font-smoothing: antialiased; user-select: none;
  }
  .shell {
    display: flex; flex-direction: column; height: 100%;
    border: 1px solid var(--border); border-radius: 14px; overflow: hidden;
  }
  .header {
    display: flex; align-items: center; justify-content: space-between;
    padding: 10px 12px 9px; background: var(--surface); border-bottom: 1px solid var(--border);
    -webkit-app-region: drag; cursor: move;
  }
  .step-pill {
    display: inline-flex; align-items: center; gap: 6px;
    font-size: 12px; font-weight: 600; color: var(--ink);
  }
  .step-badge {
    font-size: 10.5px; font-weight: 700; padding: 2px 7px; border-radius: 999px;
    background: var(--accent); color: #fff;
  }
  .close-btn {
    -webkit-app-region: no-drag; border: none; background: transparent; color: var(--muted);
    width: 24px; height: 24px; border-radius: 6px; font-size: 16px; line-height: 1;
    cursor: pointer; display: flex; align-items: center; justify-content: center;
  }
  .close-btn:hover { background: var(--border); color: var(--ink); }
  .body {
    flex: 1; padding: 12px; display: flex; flex-direction: column; gap: 10px;
  }
  .hint {
    margin: 0; font-size: 12px; line-height: 1.45; color: var(--muted);
  }
  .drag-tile {
    display: flex; align-items: center; gap: 11px; padding: 11px 12px;
    border-radius: 12px; border: 2px dashed var(--accent);
    background: var(--accent-soft); cursor: grab; transition: transform 120ms ease, box-shadow 120ms ease;
  }
  .drag-tile:hover { transform: translateY(-1px); box-shadow: 0 4px 12px rgba(37, 99, 235, 0.16); }
  .drag-tile:active { cursor: grabbing; transform: scale(0.99); }
  .drag-icon {
    width: 44px; height: 44px; border-radius: 10px; flex-shrink: 0; pointer-events: none;
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.15);
  }
  .drag-meta { min-width: 0; flex: 1; }
  .drag-name { margin: 0; font-size: 13.5px; font-weight: 700; color: var(--ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .drag-cta { margin: 3px 0 0; font-size: 11.5px; font-weight: 600; color: var(--accent); }
  .status-bar {
    display: flex; align-items: center; gap: 7px; padding: 7px 10px;
    border-radius: 9px; font-size: 11.5px; font-weight: 500;
    background: var(--warn-soft); color: var(--warn);
  }
  .status-bar.ok { background: var(--ok-soft); color: var(--ok); }
  .dot {
    width: 7px; height: 7px; border-radius: 999px; background: currentColor; flex-shrink: 0;
  }
  .primary-btn {
    width: 100%; height: 34px; border: none; border-radius: 9px;
    background: var(--accent); color: #fff; font-size: 12.5px; font-weight: 600;
    cursor: pointer; display: none; align-items: center; justify-content: center;
  }
  .primary-btn.visible { display: flex; }
  .primary-btn:hover { filter: brightness(1.06); }
  .footer {
    display: flex; align-items: center; justify-content: space-between; gap: 6px;
    padding-top: 2px;
  }
  .link-btn {
    border: 1px solid var(--border); background: var(--surface); color: var(--ink);
    border-radius: 7px; padding: 5px 8px; font-size: 11px; font-weight: 500;
    cursor: pointer; white-space: nowrap; flex: 1; text-align: center;
  }
  .link-btn:hover { border-color: var(--accent); color: var(--accent); }
</style>
</head>
<body>
  <div class="shell">
    <div class="header">
      <div class="step-pill">
        <span id="stepBadge" class="step-badge">1/2</span>
        <span id="stepTitle">辅助功能授权</span>
      </div>
      <button id="closeBtn" class="close-btn" title="关闭">×</button>
    </div>
    <div class="body">
      <p id="hint" class="hint">按住下方图标，直接拖进左侧「系统设置」列表并打开开关（系统设置已在最前面）。</p>
      <div id="dragTile" class="drag-tile" draggable="true">
        <img id="dragIcon" class="drag-icon" draggable="false" alt="RailWise AI" />
        <div class="drag-meta">
          <p id="dragName" class="drag-name">RailWise AI.app</p>
          <p id="dragCta" class="drag-cta">← 按住我，拖进左侧系统设置列表</p>
        </div>
      </div>
      <div id="statusBar" class="status-bar">
        <span class="dot"></span>
        <span id="statusText">等待拖入授权（自动实时检测中）...</span>
      </div>
      <button id="relaunchBtn" class="primary-btn">重启 RailWise AI 使权限生效</button>
      <div class="footer">
        <button id="openBtn" class="link-btn">打开设置页</button>
        <button id="finderBtn" class="link-btn">Finder 定位</button>
        <button id="resetBtn" class="link-btn">重置旧缓存</button>
      </div>
    </div>
  </div>
  <script>
    var currentState = null;
    function render(s) {
      currentState = s;
      var zh = s.locale !== 'en';
      var isAcc = s.pane === 'accessibility';
      document.getElementById('stepBadge').textContent = s.completed ? '✓' : (isAcc ? '1/2' : '2/2');
      document.getElementById('stepTitle').textContent = s.completed
        ? (zh ? '电脑操控已就绪' : 'Computer Use Ready')
        : isAcc
          ? (zh ? '辅助功能授权' : 'Accessibility Grant')
          : (zh ? '屏幕录制授权' : 'Screen Recording Grant');
      document.getElementById('hint').textContent = s.completed
        ? (zh ? '两项系统权限已验证生效，即将返回主窗口。' : 'Permissions verified. Returning to RailWise AI...')
        : s.needsRestart
          ? (zh ? '屏幕录制权限需重启一次 RailWise AI 才能在底层驱动生效，重启后自动开启电脑操控。' : 'Restart RailWise AI once so Screen Recording activates for the driver.')
          : isAcc
            ? (zh ? '按住下方图标，拖进左侧「辅助功能」列表并打开开关。授权后自动进入下一步。' : 'Drag the icon below into Accessibility on the left and toggle it on.')
            : (zh ? '按住下方图标，拖进左侧「屏幕与系统音频录制」列表并打开开关。' : 'Drag the icon below into Screen Recording on the left and toggle it on.');
      var iconEl = document.getElementById('dragIcon');
      if (s.iconDataUrl) iconEl.src = s.iconDataUrl;
      document.getElementById('dragName').textContent = s.appName || 'RailWise AI.app';
      document.getElementById('dragCta').textContent = zh ? '← 按住我，拖进左侧系统设置列表' : '← Drag into System Settings';
      var bar = document.getElementById('statusBar');
      bar.className = 'status-bar' + ((s.completed || (isAcc ? s.accessibilityGranted : s.screenRecordingGranted)) ? ' ok' : '');
      document.getElementById('statusText').textContent = s.statusMessage || (zh ? '等待拖入授权（自动实时检测中）...' : 'Waiting for grant...');
      var relaunchBtn = document.getElementById('relaunchBtn');
      relaunchBtn.textContent = zh ? '重启 RailWise AI 立即生效（自动开启操控）' : 'Restart RailWise AI to Apply';
      relaunchBtn.className = 'primary-btn' + (s.needsRestart || (!isAcc && s.screenRecordingGranted && !s.completed) ? ' visible' : '');
      document.getElementById('openBtn').textContent = zh ? '打开设置页' : 'Open Pane';
      document.getElementById('finderBtn').textContent = zh ? 'Finder 定位' : 'Finder';
      document.getElementById('resetBtn').textContent = zh ? '重置旧缓存' : 'Reset TCC';
    }
    document.getElementById('dragTile').addEventListener('dragstart', function(e) {
      e.preventDefault();
      window.cuaDragHelper.startDrag();
    });
    document.getElementById('closeBtn').addEventListener('click', function() { window.cuaDragHelper.close(); });
    document.getElementById('openBtn').addEventListener('click', function() {
      if (currentState) window.cuaDragHelper.openSettings(currentState.pane);
    });
    document.getElementById('finderBtn').addEventListener('click', function() { window.cuaDragHelper.revealInFinder(); });
    document.getElementById('resetBtn').addEventListener('click', function() {
      if (currentState) window.cuaDragHelper.resetPermission(currentState.pane);
    });
    document.getElementById('relaunchBtn').addEventListener('click', function() { window.cuaDragHelper.relaunch(); });
    window.cuaDragHelper.onState(render);
    window.cuaDragHelper.ready().then(render);
  </script>
</body>
</html>`

export function computeDragHelperBounds(workArea: { x: number; y: number; width: number; height: number }): {
  x: number
  y: number
  width: number
  height: number
} {
  const width = Math.min(HELPER_WIDTH, Math.max(280, workArea.width - 32))
  const height = Math.min(HELPER_HEIGHT, Math.max(240, workArea.height - 48))
  const x = Math.max(workArea.x + 16, workArea.x + workArea.width - width - HELPER_MARGIN_RIGHT)
  const y = Math.min(
    workArea.y + Math.max(16, workArea.height - height - 24),
    workArea.y + HELPER_MARGIN_TOP
  )
  return { x: Math.round(x), y: Math.round(y), width, height }
}

type HelperDeps = {
  getCuaService: () => ManagedCuaDriverService
  getMainWindow: () => BrowserWindow | null
  getLocale?: () => Promise<'zh' | 'en'> | 'zh' | 'en'
  onStatusUpdated?: (status: ManagedCuaDriverStatus) => Promise<void> | void
}

function resolveBundledDockIconDataUrl(): string | null {
  try {
    const dir = dirname(fileURLToPath(import.meta.url))
    const normalized = workwiseDockPng.replace(/^\/+/, '')
    const candidates = [
      join(dir, normalized),
      join(process.cwd(), 'src', 'asset', 'img', 'workwise_dock.png')
    ]
    for (const candidate of candidates) {
      if (existsSync(candidate)) {
        return `data:image/png;base64,${readFileSync(candidate).toString('base64')}`
      }
    }
  } catch { /* fallback to dragTarget icon */ }
  return null
}

/**
 * Compact, floating macOS side-car helper window for drag-to-System-Settings TCC
 * onboarding. Never pins or raises the full 1280px RailWise AI window above
 * System Settings—instead docks a 344x304 draggable app card neatly beside
 * System Settings and auto-advances Accessibility -> Screen Recording -> Ready.
 */
export class CuaDragHelperService {
  private win: BrowserWindow | null = null
  private pollTimer: ReturnType<typeof setInterval> | null = null
  private ipcRegistered = false
  private advancing = false
  private state: CuaDragHelperState = {
    pane: 'accessibility',
    appName: 'RailWise AI.app',
    iconDataUrl: '',
    accessibilityGranted: false,
    screenRecordingGranted: false,
    needsRestart: false,
    completed: false,
    busy: false,
    statusMessage: '等待拖入授权（自动实时检测中）...',
    locale: 'zh'
  }

  constructor(private readonly deps: HelperDeps) {}

  private isTrustedHelperSender(senderId: number): boolean {
    return Boolean(this.win && !this.win.isDestroyed() && this.win.webContents.id === senderId)
  }

  private pushState(): void {
    if (!this.win || this.win.isDestroyed()) return
    this.win.webContents.send('cua-drag-helper:state', this.state)
  }

  private async ensureIpcRegistered(): Promise<void> {
    if (this.ipcRegistered) return
    const { ipcMain } = await import('electron')
    this.ipcRegistered = true

    ipcMain.handle('cua-drag-helper:get-state', (event) => {
      if (!this.isTrustedHelperSender(event.sender.id)) throw new Error('Untrusted drag helper sender')
      return this.state
    })
    ipcMain.on('cua-drag-helper:start-drag', (event) => {
      if (!this.isTrustedHelperSender(event.sender.id)) return
      const payload = this.deps.getCuaService().getDragPayloadSync()
      if (!payload) return
      event.sender.startDrag({ file: payload.file, icon: payload.icon })
    })
    ipcMain.handle('cua-drag-helper:open-settings', async (event, input: { pane?: CuaDriverPermissionPane }) => {
      if (!this.isTrustedHelperSender(event.sender.id)) throw new Error('Untrusted drag helper sender')
      const pane: CuaDriverPermissionPane = input?.pane === 'screen' ? 'screen' : 'accessibility'
      await this.deps.getCuaService().requestPermission(pane)
    })
    ipcMain.handle('cua-drag-helper:reset-permission', async (event, input: { pane?: CuaDriverPermissionPane }) => {
      if (!this.isTrustedHelperSender(event.sender.id)) throw new Error('Untrusted drag helper sender')
      const pane: CuaDriverPermissionPane = input?.pane === 'screen' ? 'screen' : 'accessibility'
      await this.deps.getCuaService().resetMacPermission(pane)
    })
    ipcMain.handle('cua-drag-helper:reveal-in-finder', async (event) => {
      if (!this.isTrustedHelperSender(event.sender.id)) throw new Error('Untrusted drag helper sender')
      await this.deps.getCuaService().revealAppInFinder()
    })
    ipcMain.handle('cua-drag-helper:relaunch', async (event) => {
      if (!this.isTrustedHelperSender(event.sender.id)) throw new Error('Untrusted drag helper sender')
      this.close()
      await this.deps.getCuaService().relaunchForPermissions()
    })
    ipcMain.handle('cua-drag-helper:close', (event) => {
      if (!this.isTrustedHelperSender(event.sender.id)) throw new Error('Untrusted drag helper sender')
      this.close()
    })
  }

  async open(requestedPane?: CuaDriverPermissionPane): Promise<void> {
    if (process.platform !== 'darwin') return
    const svc = this.deps.getCuaService()
    const diag = await svc.diagnose()
    const mainWin = this.deps.getMainWindow()
    if (mainWin && !mainWin.isDestroyed()) {
      // Never pin the huge main window on top of System Settings.
      mainWin.setAlwaysOnTop(false)
    }

    const perms = diag.status.permissions
    const accessibilityGranted = perms.accessibility === 'granted'
    const screenRecordingGranted = perms.screenRecording === 'granted'
    const pane: CuaDriverPermissionPane =
      requestedPane ?? (!accessibilityGranted ? 'accessibility' : 'screen')
    const locale = (await this.deps.getLocale?.()) ?? 'zh'
    const appName = perms.dragTarget?.appName || 'RailWise AI.app'
    const iconDataUrl =
      (/railwise/i.test(appName) ? resolveBundledDockIconDataUrl() : null) ||
      perms.dragTarget?.iconDataUrl ||
      ''

    this.state = {
      pane,
      appName,
      iconDataUrl,
      accessibilityGranted,
      screenRecordingGranted,
      needsRestart: false,
      completed: false,
      busy: false,
      statusMessage: locale === 'zh'
        ? (pane === 'accessibility' ? '等待拖入「辅助功能」并打开开关...' : '等待拖入「屏幕录制」并打开开关...')
        : (pane === 'accessibility' ? 'Waiting for Accessibility toggle...' : 'Waiting for Screen Recording toggle...'),
      locale
    }

    await this.ensureIpcRegistered()
    // Open macOS System Settings FIRST so System Settings rises cleanly to front-center.
    await svc.requestPermission(pane)

    const { BrowserWindow, screen } = await import('electron')
    const display = mainWin && !mainWin.isDestroyed()
      ? screen.getDisplayMatching(mainWin.getBounds())
      : screen.getPrimaryDisplay()
    const bounds = computeDragHelperBounds(display.workArea)

    if (!this.win || this.win.isDestroyed()) {
      const preloadPath = join(dirname(fileURLToPath(import.meta.url)), '../preload/cua-drag-helper.cjs')
      const win = new BrowserWindow({
        ...(process.platform === 'darwin' ? { type: 'panel' } : {}),
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        frame: false,
        resizable: false,
        maximizable: false,
        minimizable: false,
        fullscreenable: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        hasShadow: true,
        show: false,
        webPreferences: {
          preload: preloadPath,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true
        }
      })
      win.setAlwaysOnTop(true, 'floating')
      // CRITICAL: skipTransformProcessType: true avoids macOS hiding RailWise's Dock icon
      // and pushing the main window behind other apps.
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
      win.on('closed', () => {
        this.stopPolling()
        this.win = null
      })
      this.win = win
      await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(HELPER_HTML)}`)
    } else {
      this.win.setBounds(bounds)
    }

    this.pushState()
    // Show without stealing focus from System Settings so System Settings remains front & usable!
    this.win.showInactive()
    this.startPolling()
  }

  private startPolling(): void {
    this.stopPolling()
    this.pollTimer = setInterval(() => {
      void this.pollTick()
    }, POLL_INTERVAL_MS)
  }

  private stopPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
    }
  }

  private async pollTick(): Promise<void> {
    if (this.advancing || !this.win || this.win.isDestroyed()) return
    this.advancing = true
    try {
      const svc = this.deps.getCuaService()
      const perms = await svc.checkPermissions(false)
      const accOk = perms.accessibility === 'granted'
      const scrOk = perms.screenRecording === 'granted'
      const zh = this.state.locale !== 'en'

      this.state = {
        ...this.state,
        accessibilityGranted: accOk,
        screenRecordingGranted: scrOk
      }

      if (this.state.pane === 'accessibility' && accOk) {
        if (!scrOk) {
          this.state = {
            ...this.state,
            pane: 'screen',
            statusMessage: zh ? '✓ 辅助功能已授权！已自动切换到「屏幕录制」...' : '✓ Accessibility granted! Opening Screen Recording...'
          }
          this.pushState()
          await svc.requestPermission('screen')
          return
        }
        await this.finishAfterBothGranted()
        return
      }

      if (this.state.pane === 'screen' && accOk && scrOk && !this.state.needsRestart && !this.state.completed) {
        await this.finishAfterBothGranted()
        return
      }

      this.pushState()
    } catch {
      // ignore transient poll failures
    } finally {
      this.advancing = false
    }
  }

  private async finishAfterBothGranted(): Promise<void> {
    const svc = this.deps.getCuaService()
    const zh = this.state.locale !== 'en'
    const selfTest = await svc.runSelfTest()
    if (selfTest.screenRecordingNeedsRestart) {
      this.state = {
        ...this.state,
        pane: 'screen',
        needsRestart: true,
        statusMessage: zh
          ? '✓ 两项权限已勾选！请点下方按钮重启一次生效。'
          : '✓ Granted! Click below to restart and activate.'
      }
      this.pushState()
      return
    }
    if (selfTest.ok) {
      const completed = await svc.completeSetup()
      await this.deps.onStatusUpdated?.(completed.status)
      this.state = {
        ...this.state,
        completed: true,
        needsRestart: false,
        statusMessage: zh ? '✓ 实机自检通过，已自动开启电脑操控！' : '✓ Self-test passed! Computer Use is ready.'
      }
      this.pushState()
      this.stopPolling()
      setTimeout(() => {
        this.close()
        const mainWin = this.deps.getMainWindow()
        if (mainWin && !mainWin.isDestroyed()) {
          mainWin.show()
          mainWin.focus()
        }
      }, 900)
    }
  }

  close(): void {
    this.stopPolling()
    if (this.win && !this.win.isDestroyed()) {
      this.win.close()
    }
    this.win = null
  }
}

let helperInstance: CuaDragHelperService | undefined
export function getCuaDragHelperService(deps?: HelperDeps): CuaDragHelperService {
  if (!helperInstance && deps) {
    helperInstance = new CuaDragHelperService(deps)
  }
  if (!helperInstance) {
    throw new Error('CuaDragHelperService not initialized')
  }
  return helperInstance
}
