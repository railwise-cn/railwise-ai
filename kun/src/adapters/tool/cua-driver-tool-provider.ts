import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { inflateSync } from 'node:zlib'
import type {
  CuaActivitySnapshot,
  CuaAppGrant,
  CuaDriverCapabilityConfig,
  CuaWindowBounds
} from '../../contracts/cua-driver.js'
import {
  formatCuaApprovalSummary,
  isRailWiseSelfTarget,
  isSensitiveOrBlockedTarget,
  normalizeCuaAppId
} from '../../contracts/cua-driver.js'
import type { ToolResultImageRef } from '../../contracts/items.js'
import { createApprovalRequest } from '../../domain/approval.js'
import { waitForApprovalDecision } from '../../ports/approval-gate.js'
import type { ToolHostContext } from '../../ports/tool-host.js'
import { CuaCodeSandboxManager } from '../../services/cua-code-sandbox.js'
import { CuaTreeDiffEngine } from '../../services/cua-tree-diff.js'
import type {
  Win32DrawStrokesInput,
  Win32DrawStrokesResult
} from '../../services/win32-pointer-driver.js'
import { extractAndPersistMcpImages } from '../../services/tool-result-image-store.js'
import type { CapabilityToolProvider } from './capability-registry.js'
import { defineLocalTool } from './local-tool-definition.js'

export type CuaDriverCallClient = {
  callTool(
    input: { name: string; arguments: Record<string, unknown> },
    options?: { signal?: AbortSignal; timeout?: number }
  ): Promise<unknown>
}

export type CuaDriverToolProviderOptions = {
  config: () => CuaDriverCapabilityConfig
  dataDir: string
  getClient: () => Promise<CuaDriverCallClient>
  sandbox: CuaCodeSandboxManager
  treeDiff: CuaTreeDiffEngine
  selfPids?: () => ReadonlySet<number>
  onActivity?: (snapshot: CuaActivitySnapshot) => void
  nowIso?: () => string
  toolTimeoutMs?: number
  platform?: NodeJS.Platform
  spawnSafeApp?: (command: string, args: string[]) => Promise<void>
  foregroundTuckSettleMs?: number
  launchWindowPollIntervalMs?: number
  win32Pointer?: {
    drawStrokes(
      input: Win32DrawStrokesInput,
      options?: { signal?: AbortSignal; timeoutMs?: number }
    ): Promise<Win32DrawStrokesResult>
  }
}

export type CachedDesktopFrame = {
  deliveredWidth: number
  deliveredHeight: number
  /** Physical screenshot capture dimensions (e.g. 3840x2160 on macOS Retina 2x, 1920x1080 on Windows). */
  originalWidth: number
  originalHeight: number
  /** Logical OS desktop dimensions matching Electron DIPs & list_windows (e.g. 1920x1080 on macOS Retina 2x, 1920x1080 on Windows). */
  screenWidth: number
  screenHeight: number
}

type CachedAppInfo = {
  pid: number
  name: string
  appId: string
  executablePath?: string
}

type CachedWindowInfo = {
  pid: number
  windowId: string
  title?: string
  bounds?: CuaWindowBounds
  screenshotWidth?: number
  screenshotHeight?: number
  screenshotScale?: number
}

type CachedElementInfo = {
  pid?: number
  windowId?: string
  x?: number
  y?: number
  label?: string
}

const OBSERVE_DRIVER_TOOLS = new Set([
  'check_permissions',
  'list_apps',
  'list_windows',
  'get_window_state',
  'get_desktop_state',
  'get_screen_size',
  'get_cursor_position',
  'verify_state',
  'zoom',
  'list_sessions',
  'get_session'
])

const ACT_DRIVER_TOOLS = new Set([
  'click',
  'double_click',
  'right_click',
  'type_text',
  'set_value',
  'press_key',
  'hotkey',
  'scroll',
  'drag',
  'draw_path',
  'move_cursor',
  'bring_to_front',
  'invoke_menu',
  'set_window_frame',
  'launch_app',
  'run_steps',
  'clipboard_write',
  'start_session',
  'end_session'
])

const FOREGROUND_FALLBACK_TOOLS = new Set([
  'click',
  'double_click',
  'right_click',
  'type_text',
  'press_key',
  'hotkey',
  'scroll',
  'drag',
  'move_cursor',
  'invoke_menu',
  'run_steps'
])

const BACKGROUND_UNAVAILABLE_RE = /\bbackground_unavailable\b|ignores?\s+background|often\s+drop\s+background|may\s+not\s+have\s+arrived|retry\s+with\s+delivery_mode[:\s"']+foreground|background\s+(?:input|delivery|click|keys?|drag|scroll|action|combo).*(?:not\s+supported|unavailable|refused|failed|did\s+not|cannot)|retry.*foreground|requires?\s+foreground/i

/**
 * Chromium, WebKit, Gecko, and Electron desktop apps routinely drop macOS
 * background CGEvent key/mouse delivery on web content surfaces (HTML5 games,
 * web apps, canvases). Under `smart_background`, interactive input targeting
 * these apps automatically uses `foreground` delivery on the first try.
 */
const WEB_SURFACE_FOREGROUND_PATTERNS: readonly RegExp[] = [
  /^com\.google\.chrome(?:\.|$)/i,
  /^com\.apple\.safari(?:\.|$)/i,
  /^com\.microsoft\.edgemac(?:\.|$)/i,
  /^company\.thebrowser\.browser(?:\.|$)/i,
  /^com\.brave\.browser(?:\.|$)/i,
  /^org\.mozilla\.firefox(?:\.|$)/i,
  /^com\.operasoftware\.opera(?:\.|$)/i,
  /^com\.vivaldi\.vivaldi(?:\.|$)/i,
  /^com\.chromium\.chromium(?:\.|$)/i,
  /^com\.microsoft\.vscode(?:\.|$)/i,
  /^com\.tinyspeck\.slackmacgap(?:\.|$)/i,
  /^com\.tencent\.xinwechat(?:\.|$)/i,
  /^com\.alibaba\.dingtalkmac(?:\.|$)/i,
  /^com\.apple\.freeform(?:\.|$)/i,
  /(?:^|[\\/])(?:chrome|msedge|firefox|brave|opera|vivaldi|mspaint|notepad|code|explorer|wechat|dingtalk|acad|excel|winword|powerpnt|electron)\.exe$/i,
  /^microsoft\.(?:paint|windowsnotepad|windowscalculator)_/i,
  /\b(?:google\s+chrome|chromium|safari|microsoft\s+edge|brave\s+browser|firefox|vivaldi|opera|paint|freeform|画图|无边记)\b/i
]

function requiresSmartForegroundDelivery(target: { appId?: string; appName?: string; executablePath?: string }): boolean {
  const candidates = [target.appId, target.appName, target.executablePath]
    .map((v) => v?.trim().toLowerCase() ?? '')
    .filter(Boolean)
  return candidates.some((c) => WEB_SURFACE_FOREGROUND_PATTERNS.some((re) => re.test(c)))
}

const HIGH_RISK_DRIVER_TOOLS = new Set([
  'invoke_menu',
  'clipboard_read'
])

const DESKTOP_SCOPE_TOOLS = new Set([
  'click',
  'drag',
  'move_cursor',
  'scroll',
  'type_text',
  'press_key',
  'hotkey'
])

export type ResolvedAppLaunchPlan = {
  displayName: string
  primaryArgs: Record<string, unknown>
  fallbackArgs?: Record<string, unknown>
  safeSpawn?: { command: string; args: string[] }
}

type AppLaunchAliasRule = {
  match: RegExp
  win32?: ResolvedAppLaunchPlan
  darwin?: ResolvedAppLaunchPlan
}

const APP_LAUNCH_ALIAS_RULES: readonly AppLaunchAliasRule[] = [
  {
    match: /^(?:画图|画布|画板|系统画图|无边记|freeform|ms\s*paint|mspaint(?:\.exe)?|paint|microsoft\.paint|com\.apple\.freeform)$/i,
    win32: {
      displayName: '画图',
      primaryArgs: { bundle_id: 'Microsoft.Paint_8wekyb3d8bbwe!App' },
      fallbackArgs: { name: 'mspaint.exe' },
      safeSpawn: { command: 'mspaint.exe', args: [] }
    },
    darwin: {
      displayName: '无边记',
      primaryArgs: { bundle_id: 'com.apple.freeform' },
      fallbackArgs: { bundle_id: 'com.apple.Preview' },
      safeSpawn: { command: '/usr/bin/open', args: ['-b', 'com.apple.freeform'] }
    }
  },
  {
    match: /^(?:记事本|文本编辑|textedit|notepad(?:\.exe)?|microsoft\.windowsnotepad|com\.apple\.textedit)$/i,
    win32: {
      displayName: '记事本',
      primaryArgs: { bundle_id: 'Microsoft.WindowsNotepad_8wekyb3d8bbwe!App' },
      fallbackArgs: { name: 'notepad.exe' },
      safeSpawn: { command: 'notepad.exe', args: [] }
    },
    darwin: {
      displayName: '文本编辑',
      primaryArgs: { bundle_id: 'com.apple.TextEdit' },
      fallbackArgs: { bundle_id: 'com.apple.Notes' },
      safeSpawn: { command: '/usr/bin/open', args: ['-b', 'com.apple.TextEdit'] }
    }
  },
  {
    match: /^(?:计算器|calculator|calc(?:\.exe)?|microsoft\.windowscalculator)$/i,
    win32: {
      displayName: '计算器',
      primaryArgs: { bundle_id: 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App' },
      fallbackArgs: { name: 'calc.exe' },
      safeSpawn: { command: 'calc.exe', args: [] }
    },
    darwin: {
      displayName: '计算器',
      primaryArgs: { bundle_id: 'com.apple.calculator' },
      safeSpawn: { command: '/usr/bin/open', args: ['-b', 'com.apple.calculator'] }
    }
  },
  {
    match: /^(?:edge|msedge(?:\.exe)?|microsoft\s*edge|com\.microsoft\.edgemac)$/i,
    win32: {
      displayName: 'Microsoft Edge',
      primaryArgs: { name: 'msedge.exe' },
      fallbackArgs: { name: 'chrome.exe' }
    },
    darwin: {
      displayName: 'Microsoft Edge',
      primaryArgs: { bundle_id: 'com.microsoft.edgemac' },
      fallbackArgs: { bundle_id: 'com.google.Chrome' }
    }
  },
  {
    match: /^(?:浏览器|默认浏览器|browser)$/i,
    win32: {
      displayName: 'Microsoft Edge',
      primaryArgs: { name: 'msedge.exe' },
      fallbackArgs: { name: 'chrome.exe' }
    },
    darwin: {
      displayName: 'Safari',
      primaryArgs: { bundle_id: 'com.apple.Safari' },
      fallbackArgs: { bundle_id: 'com.google.Chrome' }
    }
  },
  {
    match: /^(?:chrome|google\s*chrome|谷歌浏览器|chrome\.exe|com\.google\.chrome)$/i,
    win32: {
      displayName: 'Google Chrome',
      primaryArgs: { name: 'chrome.exe' },
      fallbackArgs: { name: 'msedge.exe' }
    },
    darwin: {
      displayName: 'Google Chrome',
      primaryArgs: { bundle_id: 'com.google.Chrome' },
      fallbackArgs: { bundle_id: 'com.apple.Safari' }
    }
  },
  {
    match: /^(?:word|microsoft\s*word|winword(?:\.exe)?|com\.microsoft\.word)$/i,
    win32: {
      displayName: 'Word',
      primaryArgs: { name: 'winword.exe' }
    },
    darwin: {
      displayName: 'Word',
      primaryArgs: { bundle_id: 'com.microsoft.Word' },
      safeSpawn: { command: '/usr/bin/open', args: ['-b', 'com.microsoft.Word'] }
    }
  },
  {
    match: /^(?:excel|microsoft\s*excel|excel\.exe|com\.microsoft\.excel)$/i,
    win32: {
      displayName: 'Excel',
      primaryArgs: { name: 'excel.exe' }
    },
    darwin: {
      displayName: 'Excel',
      primaryArgs: { bundle_id: 'com.microsoft.Excel' },
      safeSpawn: { command: '/usr/bin/open', args: ['-b', 'com.microsoft.Excel'] }
    }
  },
  {
    match: /^(?:powerpoint|ppt|microsoft\s*powerpoint|powerpnt(?:\.exe)?|com\.microsoft\.powerpoint)$/i,
    win32: {
      displayName: 'PowerPoint',
      primaryArgs: { name: 'powerpnt.exe' }
    },
    darwin: {
      displayName: 'PowerPoint',
      primaryArgs: { bundle_id: 'com.microsoft.Powerpoint' },
      safeSpawn: { command: '/usr/bin/open', args: ['-b', 'com.microsoft.Powerpoint'] }
    }
  },
  {
    match: /^(?:wps|wps\s*office|wps\.exe|com\.kingsoft\.wpsoffice\.mac)$/i,
    win32: {
      displayName: 'WPS Office',
      primaryArgs: { name: 'wps.exe' }
    },
    darwin: {
      displayName: 'WPS Office',
      primaryArgs: { bundle_id: 'com.kingsoft.wpsoffice.mac' },
      safeSpawn: { command: '/usr/bin/open', args: ['-b', 'com.kingsoft.wpsoffice.mac'] }
    }
  },
  {
    match: /^(?:微信|wechat|wechat\.exe|weixin)$/i,
    win32: {
      displayName: '微信',
      primaryArgs: { name: 'WeChat.exe' }
    },
    darwin: {
      displayName: '微信',
      primaryArgs: { bundle_id: 'com.tencent.xinWeChat' },
      safeSpawn: { command: '/usr/bin/open', args: ['-b', 'com.tencent.xinWeChat'] }
    }
  },
  {
    match: /^(?:钉钉|dingtalk|dingtalk\.exe)$/i,
    win32: {
      displayName: '钉钉',
      primaryArgs: { name: 'DingTalk.exe' }
    },
    darwin: {
      displayName: '钉钉',
      primaryArgs: { bundle_id: 'com.alibaba.DingTalkMac' },
      safeSpawn: { command: '/usr/bin/open', args: ['-b', 'com.alibaba.DingTalkMac'] }
    }
  },
  {
    match: /^(?:飞书|lark|feishu|com\.electron\.lark)$/i,
    win32: {
      displayName: '飞书',
      primaryArgs: { name: 'Lark.exe' }
    },
    darwin: {
      displayName: '飞书',
      primaryArgs: { bundle_id: 'com.electron.lark' },
      safeSpawn: { command: '/usr/bin/open', args: ['-b', 'com.electron.lark'] }
    }
  },
  {
    match: /^(?:vscode|vs\s*code|visual\s*studio\s*code|code\.exe)$/i,
    win32: {
      displayName: 'VS Code',
      primaryArgs: { name: 'Code.exe' }
    },
    darwin: {
      displayName: 'VS Code',
      primaryArgs: { bundle_id: 'com.microsoft.VSCode' },
      safeSpawn: { command: '/usr/bin/open', args: ['-b', 'com.microsoft.VSCode'] }
    }
  },
  {
    match: /^(?:终端|terminal|windows\s*terminal|wt(?:\.exe)?)$/i,
    win32: {
      displayName: 'Windows 终端',
      primaryArgs: { name: 'wt.exe' }
    },
    darwin: {
      displayName: '终端',
      primaryArgs: { bundle_id: 'com.apple.Terminal' },
      safeSpawn: { command: '/usr/bin/open', args: ['-b', 'com.apple.Terminal'] }
    }
  },
  {
    match: /^(?:设置|系统设置|settings|ms-settings:?)$/i,
    win32: {
      displayName: 'Windows 设置',
      primaryArgs: { urls: ['ms-settings:'] }
    },
    darwin: {
      displayName: '系统设置',
      primaryArgs: { bundle_id: 'com.apple.systempreferences' },
      safeSpawn: { command: '/usr/bin/open', args: ['-b', 'com.apple.systempreferences'] }
    }
  },
  {
    match: /^(?:资源管理器|文件资源管理器|访达|finder|explorer(?:\.exe)?|com\.apple\.finder)$/i,
    win32: {
      displayName: '文件资源管理器',
      primaryArgs: { name: 'explorer.exe' },
      safeSpawn: { command: 'explorer.exe', args: [] }
    },
    darwin: {
      displayName: '访达',
      primaryArgs: { bundle_id: 'com.apple.finder' },
      safeSpawn: { command: '/usr/bin/open', args: ['-b', 'com.apple.finder'] }
    }
  },
  {
    match: /^(?:备忘录|notes)$/i,
    darwin: {
      displayName: '备忘录',
      primaryArgs: { bundle_id: 'com.apple.Notes' },
      safeSpawn: { command: '/usr/bin/open', args: ['-b', 'com.apple.Notes'] }
    }
  },
  {
    match: /^(?:预览|preview)$/i,
    darwin: {
      displayName: '预览',
      primaryArgs: { bundle_id: 'com.apple.Preview' },
      safeSpawn: { command: '/usr/bin/open', args: ['-b', 'com.apple.Preview'] }
    }
  },
  {
    match: /^(?:safari|com\.apple\.safari)$/i,
    darwin: {
      displayName: 'Safari',
      primaryArgs: { bundle_id: 'com.apple.Safari' },
      fallbackArgs: { bundle_id: 'com.google.Chrome' }
    }
  }
]

function sanitizeSafeLaunchUrls(rawUrls: unknown): string[] {
  return Array.isArray(rawUrls)
    ? rawUrls
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter((item) => /^https?:\/\/\S+$/i.test(item) && !isBlockedBrowserScriptPayload(item))
    : []
}

function resolveWindowsBrowserSafeSpawn(
  preferred: 'chrome' | 'edge',
  rawUrls: unknown
): { command: string; args: string[] } | undefined {
  const safeUrls = sanitizeSafeLaunchUrls(rawUrls)
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files'
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
  const localAppData = process.env.LOCALAPPDATA || ''
  const chromePaths = [
    `${programFiles}\\Google\\Chrome\\Application\\chrome.exe`,
    `${programFilesX86}\\Google\\Chrome\\Application\\chrome.exe`,
    ...(localAppData ? [`${localAppData}\\Google\\Chrome\\Application\\chrome.exe`] : [])
  ]
  const edgePaths = [
    `${programFilesX86}\\Microsoft\\Edge\\Application\\msedge.exe`,
    `${programFiles}\\Microsoft\\Edge\\Application\\msedge.exe`,
    ...(localAppData ? [`${localAppData}\\Microsoft\\Edge\\Application\\msedge.exe`] : [])
  ]
  const candidates = preferred === 'chrome'
    ? [...chromePaths, ...edgePaths]
    : [...edgePaths, ...chromePaths]
  for (const exe of candidates) {
    if (existsSync(exe)) {
      return { command: exe, args: safeUrls }
    }
  }
  return undefined
}

function resolveDarwinBrowserSafeSpawn(
  preferred: 'chrome' | 'safari' | 'edge',
  rawUrls: unknown
): { command: string; args: string[] } {
  const safeUrls = sanitizeSafeLaunchUrls(rawUrls)
  const bundleChecks: Record<'chrome' | 'safari' | 'edge', { bundleId: string; appPaths: string[] }> = {
    chrome: {
      bundleId: 'com.google.Chrome',
      appPaths: ['/Applications/Google Chrome.app', `${process.env.HOME ?? ''}/Applications/Google Chrome.app`]
    },
    edge: {
      bundleId: 'com.microsoft.edgemac',
      appPaths: ['/Applications/Microsoft Edge.app', `${process.env.HOME ?? ''}/Applications/Microsoft Edge.app`]
    },
    safari: {
      bundleId: 'com.apple.Safari',
      appPaths: ['/Applications/Safari.app', '/System/Volumes/Preboot/Cryptexes/App/System/Applications/Safari.app']
    }
  }
  const order: Array<'chrome' | 'safari' | 'edge'> =
    preferred === 'chrome'
      ? ['chrome', 'safari', 'edge']
      : preferred === 'edge'
        ? ['edge', 'chrome', 'safari']
        : ['safari', 'chrome', 'edge']
  for (const key of order) {
    const entry = bundleChecks[key]
    if (key === 'safari' || entry.appPaths.some((p) => p && existsSync(p))) {
      return { command: '/usr/bin/open', args: ['-b', entry.bundleId, ...safeUrls] }
    }
  }
  return { command: '/usr/bin/open', args: safeUrls.length > 0 ? safeUrls : ['-b', 'com.apple.Safari'] }
}

/**
 * Resolves cross-platform Chinese & English desktop application aliases
 * (e.g. `画图`/`画布` -> Win11 Paint AUMID + `mspaint.exe` fallback; macOS Freeform + `/usr/bin/open` fallback).
 */
export function resolveCrossPlatformAppLaunch(
  rawArgs: Record<string, unknown>,
  platform: NodeJS.Platform = process.platform
): ResolvedAppLaunchPlan | null {
  const candidate = [rawArgs.name, rawArgs.app, rawArgs.bundle_id]
    .find((v): v is string => typeof v === 'string' && v.trim().length > 0)
    ?.trim()
  if (!candidate) return null
  for (const rule of APP_LAUNCH_ALIAS_RULES) {
    if (!rule.match.test(candidate)) continue
    const plan = platform === 'win32' ? rule.win32 : platform === 'darwin' ? rule.darwin : undefined
    if (!plan) continue
    const extra: Record<string, unknown> = {}
    if (Array.isArray(rawArgs.urls)) extra.urls = rawArgs.urls
    if (Array.isArray(rawArgs.additional_arguments)) extra.additional_arguments = rawArgs.additional_arguments
    const browserSafeSpawn =
      !plan.safeSpawn && (plan.displayName === 'Google Chrome' || plan.displayName === 'Microsoft Edge' || plan.displayName === 'Safari')
        ? platform === 'win32'
          ? resolveWindowsBrowserSafeSpawn(plan.displayName === 'Google Chrome' ? 'chrome' : 'edge', rawArgs.urls)
          : platform === 'darwin'
            ? resolveDarwinBrowserSafeSpawn(
                plan.displayName === 'Google Chrome' ? 'chrome' : plan.displayName === 'Microsoft Edge' ? 'edge' : 'safari',
                rawArgs.urls
              )
            : undefined
        : undefined
    const effectiveSafeSpawn = plan.safeSpawn ?? browserSafeSpawn
    return {
      displayName: plan.displayName,
      primaryArgs: { ...extra, ...plan.primaryArgs },
      ...(plan.fallbackArgs ? { fallbackArgs: { ...extra, ...plan.fallbackArgs } } : {}),
      ...(effectiveSafeSpawn ? { safeSpawn: effectiveSafeSpawn } : {})
    }
  }
  return null
}

/**
 * Converts DeepSeek-Harness-style `0..999` relative integer thousandths into
 * delivered screenshot pixels (which `cua-driver`'s `desktop_capture_scale`
 * maps to true physical pixels ONCE — never double-scaled).
 */
export function convertRelativeToDeliveredPoint(
  x: number,
  y: number,
  frame: Pick<CachedDesktopFrame, 'deliveredWidth' | 'deliveredHeight'>
): { x: number; y: number } {
  const clampRatio = (v: number): number => Math.max(0, Math.min(999, v)) / 1000
  return {
    x: Math.min(frame.deliveredWidth - 1, Math.max(0, Math.round(clampRatio(x) * frame.deliveredWidth))),
    y: Math.min(frame.deliveredHeight - 1, Math.max(0, Math.round(clampRatio(y) * frame.deliveredHeight)))
  }
}

function defaultSpawnSafeApp(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      const child = spawn(command, args, {
        detached: true,
        stdio: 'ignore',
        shell: false
      })
      child.once('error', reject)
      child.once('spawn', () => {
        child.unref()
        resolve()
      })
    } catch (error) {
      reject(error)
    }
  })
}

async function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    signal.throwIfAborted()
  }
  await new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal.reason instanceof Error ? signal.reason : new Error('Aborted'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

const DESTRUCTIVE_HOTKEY_RE = /^(?:(?:cmd|command|meta|ctrl|control)\+(?:q|w|backspace|delete)|alt\+f4|shift\+delete)$/i
const BLOCKED_SCRIPT_SCHEME_RE = /^\s*(?:(?:javascript|vbscript)\s*:|data\s*:\s*(?:text\/html|text\/javascript|application\/javascript)\b)/i
const DEFAULT_CALL_TIMEOUT_MS = 30_000

function stripInvisibleControlChars(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (
      code <= 0x1f ||
      code === 0x7f ||
      (code >= 0x200b && code <= 0x200f) ||
      code === 0xfeff
    ) {
      continue
    }
    out += value[i]!
  }
  return out
}

/**
 * Blocks browser-omnibox / Self-XSS script injection payloads (`javascript:...`,
 * `vbscript:...`, `data:text/html...`). Desktop CUA must interact with web apps
 * through visible mouse/keyboard actions and lightweight screenshots instead.
 */
export function isBlockedBrowserScriptPayload(value: string): boolean {
  if (BLOCKED_SCRIPT_SCHEME_RE.test(stripInvisibleControlChars(value))) return true
  return value
    .split(/\r?\n/)
    .some((line) => BLOCKED_SCRIPT_SCHEME_RE.test(stripInvisibleControlChars(line)))
}

function assertNoBrowserScriptInjection(method: string, args: Record<string, unknown>): void {
  const reject = (): never => {
    throw fail(
      'cua_script_injection_blocked',
      '安全与交互护栏已拦截：禁止在浏览器地址栏或输入框中注入 javascript:/data: 脚本来读取页面状态或篡改网页对象。请像真人一样直接使用鼠标点击（cua_click）、鼠标拖拽（cua_drag）、方向键/按键（cua_press_key）并配合轻量窗口截图（cua_get_window_state，设 include_accessibility_tree=false, include_screenshot=true, max_image_dimension=800）观察画面变化。'
    )
  }
  if (method === 'type_text' && typeof args.text === 'string' && isBlockedBrowserScriptPayload(args.text)) {
    reject()
  }
  if (method === 'set_value' && typeof args.value === 'string' && isBlockedBrowserScriptPayload(args.value)) {
    reject()
  }
  if (method === 'clipboard_write' && typeof args.text === 'string' && isBlockedBrowserScriptPayload(args.text)) {
    reject()
  }
  if (method === 'launch_app' && Array.isArray(args.urls)) {
    for (const url of args.urls) {
      if (typeof url === 'string' && isBlockedBrowserScriptPayload(url)) reject()
    }
  }
  if (method === 'run_steps' && Array.isArray(args.steps)) {
    for (const step of args.steps) {
      if (!isRecord(step) || !isRecord(step.args)) continue
      assertNoBrowserScriptInjection(String(step.tool || ''), step.args)
    }
  }
}

function fail(code: string, message: string): Error {
  return Object.assign(new Error(message), { code })
}

type ActiveTargetWindow = {
  pid: number
  windowId?: number
  appName?: string
  title?: string
  bounds?: CuaWindowBounds
  isPaintApp?: boolean
}

function isPaintLikeTarget(appName?: string, title?: string): boolean {
  const combined = `${appName ?? ''} ${title ?? ''}`.trim()
  return Boolean(combined && /(?:画图|\bpaint\b|mspaint)/i.test(combined))
}

function buildLaunchWindowMatchers(
  rawArgs: Record<string, unknown>,
  launchPlan: ResolvedAppLaunchPlan | null
): RegExp[] {
  const tokens: string[] = []
  const candidates = [
    launchPlan?.displayName,
    launchPlan?.safeSpawn?.command,
    typeof rawArgs.name === 'string' ? rawArgs.name : undefined,
    typeof rawArgs.app === 'string' ? rawArgs.app : undefined,
    typeof rawArgs.bundle_id === 'string' ? rawArgs.bundle_id : undefined
  ].filter((v): v is string => Boolean(v && v.trim()))

  const joined = candidates.join(' ')
  if (/(?:画图|画布|画板|无边记|freeform|mspaint|paint)/i.test(joined)) {
    return [/画图/i, /\bpaint\b/i, /mspaint/i, /无边记/i, /freeform/i, /预览/i, /preview/i]
  }
  if (/(?:记事本|文本编辑|textedit|notepad)/i.test(joined)) {
    return [/记事本/i, /notepad/i, /文本编辑/i, /textedit/i]
  }
  if (/(?:计算器|calculator|calc(?:\.exe)?)/i.test(joined)) {
    return [/计算器/i, /calculator/i]
  }
  if (/(?:chrome|谷歌浏览器|com\.google\.chrome)/i.test(joined)) {
    return [/chrome/i, /谷歌浏览器/i]
  }
  if (/(?:safari|com\.apple\.safari)/i.test(joined)) {
    return [/safari/i]
  }
  if (/(?:edge|msedge|com\.microsoft\.edgemac)/i.test(joined)) {
    return [/edge/i, /msedge/i]
  }
  if (/(?:访达|finder|资源管理器|explorer)/i.test(joined)) {
    return [/访达/i, /finder/i, /资源管理器/i, /explorer/i]
  }
  for (const raw of candidates) {
    const cleaned = raw.trim().replace(/\.exe$/i, '').replace(/!.*$/, '')
    if (cleaned.length >= 2) {
      tokens.push(cleaned)
    }
  }
  return [...new Set(tokens)].map((tok) => new RegExp(tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'))
}

function extractWindowListEntries(raw: unknown): Record<string, unknown>[] {
  const parsed = parseDriverStructuredPayload(raw)
  const list = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed) && Array.isArray(parsed.windows)
      ? parsed.windows
      : []
  return list.filter((item): item is Record<string, unknown> => isRecord(item))
}

function pickBestMatchedWindow(
  entries: Record<string, unknown>[],
  matchers: RegExp[],
  selfPids: ReadonlySet<number>,
  preferredPid?: number
): ActiveTargetWindow | undefined {
  let fallbackCandidate: ActiveTargetWindow | undefined
  for (const item of entries) {
    const pid = toSafeInt(item.pid)
    const windowId = toSafeInt(item.window_id ?? item.windowId ?? item.id)
    if (pid === undefined || windowId === undefined) continue
    if (selfPids.has(pid)) continue
    const title = typeof item.title === 'string' ? item.title : undefined
    const appName =
      typeof item.app_name === 'string'
        ? item.app_name
        : typeof item.app === 'string'
          ? item.app
          : typeof item.name === 'string'
            ? item.name
            : typeof item.process_name === 'string'
              ? item.process_name
              : undefined
    const bounds = parseBounds(item.bounds ?? item.frame)
    const sizable = !bounds || (bounds.width >= 180 && bounds.height >= 140)
    const haystack = `${title ?? ''} ${appName ?? ''}`.trim()
    const matchesTitleOrApp = matchers.length === 0 || matchers.some((re) => re.test(haystack))
    const matchesPid = preferredPid !== undefined && pid === preferredPid
    if (!matchesTitleOrApp && !matchesPid) continue
    const resolved: ActiveTargetWindow = {
      pid,
      windowId,
      ...(appName ? { appName } : {}),
      ...(title ? { title } : {}),
      ...(bounds ? { bounds } : {}),
      isPaintApp: isPaintLikeTarget(appName, title)
    }
    if (sizable && matchesTitleOrApp) return resolved
    if (!fallbackCandidate && (sizable || matchesPid)) {
      fallbackCandidate = resolved
    }
  }
  return fallbackCandidate
}

function extractDesktopActiveWindow(
  rawResult: unknown,
  selfPids: ReadonlySet<number>
): ActiveTargetWindow | undefined {
  const parsed = parseDriverStructuredPayload(rawResult)
  if (!isRecord(parsed)) return undefined
  const active = isRecord(parsed.active_window)
    ? parsed.active_window
    : isRecord(parsed.focused_window)
      ? parsed.focused_window
      : isRecord(parsed.frontmost_window)
        ? parsed.frontmost_window
        : undefined
  if (!active) return undefined
  const pid = toSafeInt(active.pid)
  if (pid === undefined || selfPids.has(pid)) return undefined
  const windowId = toSafeInt(active.window_id ?? active.windowId ?? active.id)
  const title = typeof active.title === 'string' ? active.title : undefined
  const appName =
    typeof active.app_name === 'string'
      ? active.app_name
      : typeof active.app === 'string'
        ? active.app
        : typeof active.name === 'string'
          ? active.name
          : undefined
  if (isRailWiseSelfTarget({ pid, appName: appName ?? title, selfPids })) return undefined
  const bounds = parseBounds(active.bounds ?? active.frame)
  return {
    pid,
    ...(windowId !== undefined ? { windowId } : {}),
    ...(appName ? { appName } : {}),
    ...(title ? { title } : {}),
    ...(bounds ? { bounds } : {}),
    isPaintApp: isPaintLikeTarget(appName, title)
  }
}

function detectDesktopFrontmostSelf(rawResult: unknown, selfPids: ReadonlySet<number>): boolean {
  const parsed = parseDriverStructuredPayload(rawResult)
  if (!isRecord(parsed)) return false
  const frontPid = toSafeInt(
    parsed.frontmost_pid ??
    (isRecord(parsed.active_window) ? parsed.active_window.pid : undefined) ??
    (isRecord(parsed.focused_window) ? parsed.focused_window.pid : undefined)
  )
  const activeWin = isRecord(parsed.active_window)
    ? parsed.active_window
    : isRecord(parsed.focused_window)
      ? parsed.focused_window
      : undefined
  const frontTitle =
    (typeof activeWin?.title === 'string' ? activeWin.title : undefined) ??
    (typeof parsed.frontmost_window_title === 'string' ? parsed.frontmost_window_title : undefined)
  const frontApp =
    (typeof activeWin?.app_name === 'string' ? activeWin.app_name : undefined) ??
    (typeof activeWin?.app === 'string' ? activeWin.app : undefined) ??
    (typeof parsed.frontmost_app === 'string' ? parsed.frontmost_app : undefined)
  if (frontPid === undefined && !frontTitle && !frontApp) return false
  return isRailWiseSelfTarget({
    ...(frontPid !== undefined ? { pid: frontPid } : {}),
    ...(frontApp || frontTitle ? { appName: frontApp ?? frontTitle } : {}),
    selfPids
  })
}

type PixelRect = { x: number; y: number; width: number; height: number }

type DesktopVisualTracker = {
  lastImageSha256?: string
  lastImagePath?: string
  lastCursorDelivered?: { x: number; y: number }
  actedSinceLastCapture: boolean
  lastActionKind?: string
  unchangedStreak: number
}

export type PngPixelDiffOptions = {
  /** Exclude OS menu bar, centered top CUA HUD pill, and bottom Dock/taskbar on real desktop frames. */
  excludeSystemOverlays?: boolean
  /** Additional rectangles in image pixel coordinates to exclude (e.g. CUA floating cursor badge). */
  excludeRects?: ReadonlyArray<PixelRect>
  /** Optional Region of Interest (e.g. padded bounding box of drawn strokes). */
  roi?: PixelRect
}

export type PngPixelDiffResult = {
  width: number
  height: number
  totalPixels: number
  changedPixels: number
  changedRatio: number
  changedBounds?: { x: number; y: number; width: number; height: number }
  roiChangedPixels?: number
}

type DecodedPng = {
  width: number
  height: number
  channels: number
  pixels: Uint8Array
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

function decodePngBestEffort(buf: Buffer): DecodedPng | undefined {
  if (buf.length < 33) return undefined
  // PNG magic signature
  if (
    buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47 ||
    buf[4] !== 0x0d || buf[5] !== 0x0a || buf[6] !== 0x1a || buf[7] !== 0x0a
  ) {
    return undefined
  }
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = -1
  let interlace = 0
  const idatChunks: Buffer[] = []
  let offset = 8
  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset)
    const type = buf.toString('ascii', offset + 4, offset + 8)
    const dataStart = offset + 8
    const dataEnd = dataStart + length
    if (dataEnd + 4 > buf.length) return undefined
    if (type === 'IHDR' && length >= 13) {
      width = buf.readUInt32BE(dataStart)
      height = buf.readUInt32BE(dataStart + 4)
      bitDepth = buf[dataStart + 8]!
      colorType = buf[dataStart + 9]!
      interlace = buf[dataStart + 12]!
    } else if (type === 'IDAT') {
      idatChunks.push(buf.subarray(dataStart, dataEnd))
    } else if (type === 'IEND') {
      break
    }
    offset = dataEnd + 4
  }
  if (width <= 0 || height <= 0 || width * height > 4_500_000) return undefined
  if (bitDepth !== 8 || interlace !== 0) return undefined
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 0 ? 1 : 0
  if (channels === 0 || idatChunks.length === 0) return undefined

  let raw: Buffer
  try {
    raw = inflateSync(Buffer.concat(idatChunks))
  } catch {
    return undefined
  }
  const stride = width * channels
  if (raw.length < height * (stride + 1)) return undefined
  const pixels = new Uint8Array(height * stride)
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1)
    const filterType = raw[rowStart]!
    const outRow = y * stride
    const prevRow = (y - 1) * stride
    for (let x = 0; x < stride; x += 1) {
      const val = raw[rowStart + 1 + x]!
      const left = x >= channels ? pixels[outRow + x - channels]! : 0
      const up = y > 0 ? pixels[prevRow + x]! : 0
      const upLeft = y > 0 && x >= channels ? pixels[prevRow + x - channels]! : 0
      let recon = val
      if (filterType === 1) recon = (val + left) & 0xff
      else if (filterType === 2) recon = (val + up) & 0xff
      else if (filterType === 3) recon = (val + ((left + up) >> 1)) & 0xff
      else if (filterType === 4) recon = (val + paethPredictor(left, up, upLeft)) & 0xff
      pixels[outRow + x] = recon
    }
  }
  return { width, height, channels, pixels }
}

function isPixelInRect(x: number, y: number, r: PixelRect): boolean {
  return x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height
}

/**
 * Pure-Node zero-dependency PNG pixel-diff analyzer. Detects both zero-change frames
 * and suspicious micro-changes (such as broken pointer drags leaving only 1px dots or
 * subtle hover/caret flicker) so the agent cannot hallucinate completion from `ok: true`.
 * Supports excluding system overlays (top menu bar, centered CUA HUD pill, bottom Dock/taskbar)
 * and floating CUA cursor badges so our own chrome never fabricates false `screenChanged: true`.
 */
export function computePngPixelDiff(
  prevPath?: string,
  nextPath?: string,
  channelThreshold = 12,
  options?: PngPixelDiffOptions
): PngPixelDiffResult | undefined {
  if (!prevPath || !nextPath || !existsSync(prevPath) || !existsSync(nextPath)) return undefined
  try {
    const a = decodePngBestEffort(readFileSync(prevPath))
    const b = decodePngBestEffort(readFileSync(nextPath))
    if (!a || !b || a.width !== b.width || a.height !== b.height || a.channels !== b.channels) {
      return undefined
    }
    const { width, height, channels } = a
    const rgbChannels = channels >= 3 ? 3 : 1
    const excluded: PixelRect[] = [...(options?.excludeRects ?? [])]
    if (options?.excludeSystemOverlays && width >= 320 && height >= 200) {
      // macOS menu bar / Windows title-edge clock strip
      excluded.push({ x: 0, y: 0, width, height: Math.max(16, Math.round(height * 0.04)) })
      // Centered top CUA floating HUD pill (456x52 DIP + drop shadow margin)
      const hudLeft = Math.floor(width * 0.22)
      const hudRight = Math.ceil(width * 0.78)
      excluded.push({ x: hudLeft, y: 0, width: hudRight - hudLeft, height: Math.max(48, Math.round(height * 0.12)) })
      // Bottom Dock / Taskbar strip (clock, tray icons, dock bounce)
      const dockTop = Math.floor(height * 0.91)
      excluded.push({ x: 0, y: dockTop, width, height: height - dockTop })
    }
    const roi = options?.roi
    let changedPixels = 0
    let roiChangedPixels = 0
    let minX = width
    let minY = height
    let maxX = -1
    let maxY = -1
    const pa = a.pixels
    const pb = b.pixels
    for (let y = 0; y < height; y += 1) {
      const rowBase = y * width * channels
      for (let x = 0; x < width; x += 1) {
        if (excluded.length > 0 && excluded.some((r) => isPixelInRect(x, y, r))) {
          continue
        }
        const idx = rowBase + x * channels
        let diff = false
        for (let c = 0; c < rgbChannels; c += 1) {
          if (Math.abs(pa[idx + c]! - pb[idx + c]!) >= channelThreshold) {
            diff = true
            break
          }
        }
        if (diff) {
          changedPixels += 1
          if (roi && isPixelInRect(x, y, roi)) {
            roiChangedPixels += 1
          }
          if (x < minX) minX = x
          if (x > maxX) maxX = x
          if (y < minY) minY = y
          if (y > maxY) maxY = y
        }
      }
    }
    const totalPixels = width * height
    return {
      width,
      height,
      totalPixels,
      changedPixels,
      changedRatio: totalPixels > 0 ? Number((changedPixels / totalPixels).toFixed(6)) : 0,
      ...(changedPixels > 0 && maxX >= minX && maxY >= minY
        ? { changedBounds: { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 } }
        : {}),
      ...(roi ? { roiChangedPixels } : {})
    }
  } catch {
    return undefined
  }
}

function hashImageFileBestEffort(filePath?: string): string | undefined {
  if (!filePath || !existsSync(filePath)) return undefined
  try {
    return createHash('sha256').update(readFileSync(filePath)).digest('hex')
  } catch {
    return undefined
  }
}

export function buildCuaRecoveryHints(
  method: string,
  errorText: string,
  platform: NodeJS.Platform
): string[] {
  const lower = errorText.toLowerCase()
  const isWin = platform === 'win32'
  if (/uipi|requireadministrator|higher-integrity|access is denied|elevat|权限隔离|管理员权限/i.test(lower)) {
    return [
      '检测到 Windows UIPI 权限隔离：目标软件以管理员权限运行，而 RailWise AI 为普通权限。',
      '请先核查是否存在非管理员窗口，或明确告知用户“以管理员身份运行 RailWise AI”或“以普通权限重新打开目标软件”，不要盲目重试同一注入。'
    ]
  }
  if (/foreground_unavailable|did not process the activation/i.test(lower)) {
    return [
      '当前前景窗口尚未接管键盘焦点（常见于空白桌面或刚切换/启动窗口）。',
      '请先调用 cua_list_windows + cua_bring_to_front 激活目标应用窗口，或在目标窗口内容区点击一下建立焦点后再发送按键/文本。'
    ]
  }
  switch (method) {
    case 'launch_app':
      return isWin
        ? [
            '先调用 cua_list_windows(on_screen_only: true) 与 cua_list_apps 检查该软件是否已在后台运行或获取准确的 launch_path/aumid。',
            '若未出现在 PATH 中，可像真人一样按 Win 键（cua_press_key({ key: "win" })）或 Win+R（cua_hotkey({ keys: ["win", "r"] })）输入软件名回车启动。'
          ]
        : [
            '先调用 cua_list_windows 与 cua_list_apps 检查该应用是否已打开或获取准确 bundle_id。',
            '可用 Cmd+Space 唤起聚焦搜索输入应用名回车启动。'
          ]
    case 'click':
    case 'double_click':
    case 'right_click':
      return [
        '调用 cua_list_windows 确认目标窗口 PID/window_id 后执行 cua_bring_to_front，再重新 cua_get_desktop_state。',
        '若像素点击被弹窗/菜单拦截，先按 Escape 关闭浮层；或调用 cua_get_window_state 用无障碍控件树 element_token 精准触发，或改用键盘 Tab/Enter/快捷键。'
      ]
    case 'type_text':
    case 'set_value':
      return [
        '先点击目标输入框确认光标焦点，或调用 cua_get_window_state 获取输入框 element_token 后用 cua_set_value 直接写入（不受中文输入法干扰）。',
        isWin
          ? '若系统中文输入法（如搜狗/五笔/拼音）吞字或乱码，改用 cua_clipboard_write({ text }) 写入剪贴板后执行 cua_hotkey({ keys: ["ctrl", "v"] }) 粘贴。'
          : '若中文输入异常，改用 cua_clipboard_write({ text }) 写入剪贴板后执行 cua_hotkey({ keys: ["cmd", "v"] }) 粘贴。'
      ]
    case 'drag':
    case 'draw_path':
      return [
        '确认目标画布/窗口已置前激活且坐标避开了顶部菜单栏/工具栏与弹窗遮挡。',
        '若目标为滑块或窗口调整，可尝试 cua_set_value、cua_set_window_frame 或键盘方向键作为替代路径。'
      ]
    case 'scroll':
      return [
        '先点击可滚动内容区域建立焦点再滚动，或改用 cua_press_key({ key: "pagedown" / "pageup" / "down" }) 或 Ctrl+F/Cmd+F 直接检索定位。'
      ]
    default:
      return [
        '调用 cua_get_desktop_state 观察当前真实屏幕状态，并尝试换用无障碍控件（cua_get_window_state）、键盘快捷键或窗口切换（cua_list_windows + cua_bring_to_front）继续达成目标。'
      ]
  }
}

function appendVisualDiffNotice(output: unknown, notice: string): unknown {
  if (isRecord(output) && Array.isArray(output.content)) {
    return {
      ...output,
      content: [...output.content, { type: 'text', text: notice }]
    }
  }
  return output
}

function appendRecoveryHintsToOutput(output: unknown, hints: string[]): unknown {
  if (hints.length === 0) return output
  const guide = `\n[CUA 遇阻换路建议]\n${hints.map((h, i) => `${i + 1}. ${h}`).join('\n')}`
  if (isRecord(output) && Array.isArray(output.content)) {
    return {
      ...output,
      content: [...output.content, { type: 'text', text: guide }],
      recoveryHints: hints
    }
  }
  if (isRecord(output)) {
    return { ...output, recoveryHints: hints }
  }
  return output
}

export function buildCuaDriverToolProvider(options: CuaDriverToolProviderOptions): CapabilityToolProvider {
  const nowIso = options.nowIso ?? (() => new Date().toISOString())
  const toolTimeoutMs = options.toolTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS
  const platform = options.platform ?? process.platform
  const spawnSafeApp = options.spawnSafeApp ?? defaultSpawnSafeApp
  const foregroundTuckSettleMs = options.foregroundTuckSettleMs ?? (platform === 'win32' ? 280 : 160)
  const launchWindowPollIntervalMs = options.launchWindowPollIntervalMs ?? 250
  const appsByPid = new Map<number, CachedAppInfo>()
  const windowsByKey = new Map<string, CachedWindowInfo>()
  const elementsByToken = new Map<string, CachedElementInfo>()
  const latestSnapshotByWindow = new Map<string, string>()
  const latestDesktopFrameByThread = new Map<string, CachedDesktopFrame>()
  const desktopVisualStateByThread = new Map<string, DesktopVisualTracker>()
  const lastTargetWindowByThread = new Map<string, ActiveTargetWindow>()
  const lastForegroundTuckByThread = new Map<string, { turnId: string; at: number }>()
  const sessionAppGrants = new Map<string, 'allow_observe' | 'allow_act'>()
  let serialChain: Promise<unknown> = Promise.resolve()

  const markDesktopActed = (threadId: string, actionKind: string): void => {
    const prev = desktopVisualStateByThread.get(threadId)
    desktopVisualStateByThread.set(threadId, {
      lastImageSha256: prev?.lastImageSha256,
      lastImagePath: prev?.lastImagePath,
      lastCursorDelivered: prev?.lastCursorDelivered,
      actedSinceLastCapture: true,
      lastActionKind: actionKind,
      unchangedStreak: prev?.unchangedStreak ?? 0
    })
  }

  const cursorBadgeRectInDelivered = (
    pt: { x: number; y: number } | undefined,
    frame: CachedDesktopFrame | undefined
  ): PixelRect | undefined => {
    if (
      !pt ||
      !frame ||
      frame.screenWidth <= 0 ||
      frame.screenHeight <= 0 ||
      frame.deliveredWidth < 320 ||
      frame.deliveredHeight < 200
    ) {
      return undefined
    }
    // Floating CUA pointer badge is 196x54 DIP offset (+2, +2) from the cursor tip;
    // pad generously around the arrow tip and badge drop shadow so moving our own badge
    // never creates fake pixel-diff hits.
    const scaleX = frame.deliveredWidth / frame.screenWidth
    const scaleY = frame.deliveredHeight / frame.screenHeight
    const badgeW = Math.max(40, Math.ceil(220 * scaleX))
    const badgeH = Math.max(24, Math.ceil(72 * scaleY))
    const pad = Math.max(10, Math.ceil(16 * Math.max(scaleX, scaleY)))
    return {
      x: Math.max(0, Math.floor(pt.x - pad)),
      y: Math.max(0, Math.floor(pt.y - pad)),
      width: badgeW + pad,
      height: badgeH + pad
    }
  }

  const recordDesktopVisualCapture = (
    threadId: string,
    imagePath?: string,
    captureOptions?: {
      strokeRoi?: PixelRect
      cursorDelivered?: { x: number; y: number }
      frame?: CachedDesktopFrame
    }
  ): { screenChanged: boolean; unchangedStreak: number; pixelDiff?: PngPixelDiffResult; alertText?: string } => {
    const hash = hashImageFileBestEffort(imagePath)
    const prev = desktopVisualStateByThread.get(threadId)
    const activeFrame = captureOptions?.frame ?? latestDesktopFrameByThread.get(threadId)
    if (!hash) {
      desktopVisualStateByThread.set(threadId, {
        lastImageSha256: prev?.lastImageSha256,
        lastImagePath: prev?.lastImagePath,
        lastCursorDelivered: captureOptions?.cursorDelivered ?? prev?.lastCursorDelivered,
        actedSinceLastCapture: false,
        lastActionKind: prev?.lastActionKind,
        unchangedStreak: prev?.unchangedStreak ?? 0
      })
      return { screenChanged: true, unchangedStreak: 0 }
    }
    const lastAction = prev?.lastActionKind ?? '上一步操作'
    const excludeRects: PixelRect[] = []
    const prevBadge = cursorBadgeRectInDelivered(prev?.lastCursorDelivered, activeFrame)
    if (prevBadge) excludeRects.push(prevBadge)
    const curBadge = cursorBadgeRectInDelivered(captureOptions?.cursorDelivered, activeFrame)
    if (curBadge) excludeRects.push(curBadge)
    const pixelDiff =
      prev?.actedSinceLastCapture && prev.lastImagePath && imagePath && prev.lastImageSha256 !== hash
        ? computePngPixelDiff(prev.lastImagePath, imagePath, 12, {
            excludeSystemOverlays: true,
            ...(excludeRects.length ? { excludeRects } : {}),
            ...(captureOptions?.strokeRoi ? { roi: captureOptions.strokeRoi } : {})
          })
        : undefined
    const effectiveChangedPixels =
      captureOptions?.strokeRoi && pixelDiff?.roiChangedPixels !== undefined
        ? pixelDiff.roiChangedPixels
        : pixelDiff?.changedPixels
    const unchangedAfterAction = Boolean(
      prev?.actedSinceLastCapture &&
      prev.lastImageSha256 &&
      (prev.lastImageSha256 === hash || (effectiveChangedPixels !== undefined && effectiveChangedPixels === 0))
    )
    const nextStreak = unchangedAfterAction ? (prev?.unchangedStreak ?? 0) + 1 : 0
    desktopVisualStateByThread.set(threadId, {
      lastImageSha256: hash,
      lastImagePath: imagePath,
      lastCursorDelivered: captureOptions?.cursorDelivered ?? prev?.lastCursorDelivered,
      actedSinceLastCapture: false,
      lastActionKind: prev?.lastActionKind,
      unchangedStreak: nextStreak
    })
    if (unchangedAfterAction) {
      const alertText = captureOptions?.strokeRoi
        ? '[CUA Drawing Verification FAILED — 绘制区域内未检测到任何落笔像素变化！] 本次画笔拖拽的目标区域内有效变化为 0 像素（已排除顶部悬浮条、系统栏与光标徽标干扰），说明画面上完全没有落笔！请立刻检视最新截图排查：(1) 确认当前选中的是「画笔/铅笔」而非「框选/移动」工具（例如 jspaint 按 Cmd+A + Delete 清空后会自动切到框选工具，必须重新点击左侧铅笔或画笔图标！）；(2) 确认全部坐标落在白色画布矩形内部（不要画到外围蓝色/灰色背景）；(3) 确认画板窗口已获焦。严禁声称已完成，必须修复并看到真实线条后再交付！'
        : nextStreak >= 2
          ? `[CUA Visual Diff Alert] 警告：已连续 ${nextStreak} 次操作（最近：${lastAction}）后桌面画面像素完全未发生变化！严禁机械重复同一动作。请立刻换路排查：(1) 调用 cua_list_windows 核查前台窗口并 cua_bring_to_front；(2) 若存在遮挡弹窗/菜单先按 Escape；(3) 改用 cua_get_window_state 无障碍控件树 element_token / cua_set_value、键盘快捷键或剪贴板粘贴（cua_clipboard_write + ${platform === 'win32' ? 'Ctrl+V' : 'Cmd+V'}）；(4) 若属于权限隔离（管理员窗口）或无法操作的系统限制，请如实向用户说明原因与解决步骤。`
          : `[CUA Visual Diff Alert] 注意：执行 ${lastAction} 后桌面画面与上一帧完全一致（无视觉变化）。请核查目标窗口是否真正获得焦点、坐标是否准确，或改用无障碍控件/快捷键/剪贴板粘贴等替代路径。`
      return { screenChanged: false, unchangedStreak: nextStreak, ...(pixelDiff ? { pixelDiff } : {}), alertText }
    }
    if (pixelDiff && prev?.actedSinceLastCapture) {
      const bounds = pixelDiff.changedBounds
      const isPointerDrag = lastAction === 'draw_path' || lastAction === 'drag'
      const measuredChanged = effectiveChangedPixels ?? pixelDiff.changedPixels
      const minHealthyStrokePixels = captureOptions?.strokeRoi ? 45 : 60
      if (
        isPointerDrag &&
        (measuredChanged < minHealthyStrokePixels || (bounds && bounds.width < 18 && bounds.height < 18))
      ) {
        const areaDesc = bounds ? `${bounds.width}x${bounds.height}px` : '0x0px'
        return {
          screenChanged: measuredChanged >= 25,
          unchangedStreak: measuredChanged < 25 ? (prev?.unchangedStreak ?? 0) + 1 : 0,
          pixelDiff,
          alertText:
            `[CUA Visual Diff Alert — 微弱/疑似断裂变化] 警告：执行 ${lastAction} 后绘制区域仅变化了 ${measuredChanged} 个像素（变化范围 ${areaDesc}），极可能未选中画笔工具（如 Cmd+A+Delete 后切到了框选工具）、坐标落在白色画布外，或仅落下孤立起点！` +
            '严禁凭 ok: true 宣称“画好了/已完成”，请立刻客观检视最新截图；确认白色画布范围并重新点击画笔/铅笔工具后再重画验收！'
        }
      }
      if (!isPointerDrag && pixelDiff.changedPixels > 0 && pixelDiff.changedPixels <= 18) {
        return {
          screenChanged: true,
          unchangedStreak: 0,
          pixelDiff,
          alertText:
            `[CUA Visual Diff Alert — 极微弱变化] 提示：执行 ${lastAction} 后画面仅变化了 ${pixelDiff.changedPixels} 个像素（可能是光标闪烁或悬停高亮，主体内容未必生效）。请仔细核对最新截图中的真实界面结果，切勿误判已完成。`
        }
      }
    }
    return { screenChanged: true, unchangedStreak: 0, ...(pixelDiff ? { pixelDiff } : {}) }
  }

  const callInternalWindowTool = async (
    client: CuaDriverCallClient,
    name: 'list_windows' | 'bring_to_front',
    args: Record<string, unknown>,
    signal: AbortSignal,
    timeout: number
  ): Promise<unknown> => {
    const allowed = driverArgAllowlist(name, platform)
    const payload: Record<string, unknown> = { ...args }
    if (allowed?.includes('session') && payload.session === undefined) {
      payload.session = 'RailWise AI'
    } else if (!allowed?.includes('session')) {
      delete payload.session
    }
    return client.callTool({ name, arguments: payload }, { signal, timeout })
  }

  const settleForegroundTuckIfNeeded = async (
    threadId: string,
    turnId: string,
    signal: AbortSignal
  ): Promise<void> => {
    if (foregroundTuckSettleMs <= 0) return
    const prev = lastForegroundTuckByThread.get(threadId)
    const now = Date.now()
    if (!prev || prev.turnId !== turnId || now - prev.at >= 15_000) {
      await abortableSleep(foregroundTuckSettleMs, signal)
    }
    lastForegroundTuckByThread.set(threadId, { turnId, at: Date.now() })
  }

  const enqueueSerial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = serialChain.then(fn, fn)
    serialChain = run.catch(() => undefined)
    return run
  }

  const selfPidSet = (): ReadonlySet<number> => {
    const provided = options.selfPids?.()
    if (provided) return provided
    const set = new Set<number>([process.pid])
    if (process.ppid > 1) set.add(process.ppid)
    return set
  }

  const isAvailable = (): boolean => {
    const cfg = options.config()
    return cfg.enabled && cfg.state === 'ready' && Boolean(cfg.executablePath)
  }

  const shouldAdvertise = (context: ToolHostContext): boolean => {
    if (!isAvailable()) return false
    if (context.threadMode === 'plan') return false
    if (context.cuaTurnActive === false) return false
    return true
  }

  const shouldAdvertiseBackgroundOnly = (context: ToolHostContext): boolean => {
    if (!shouldAdvertise(context)) return false
    return options.config().deliveryPreference !== 'foreground'
  }

  const recordDesktopFrame = (
    threadId: string,
    rawResult: unknown,
    latestImage?: ToolResultImageRef
  ): CachedDesktopFrame | undefined => {
    const parsed = parseDriverStructuredPayload(rawResult)
    const rec = isRecord(parsed) ? parsed : undefined
    const deliveredW =
      (typeof rec?.screenshot_width === 'number' && rec.screenshot_width > 0 ? rec.screenshot_width : undefined) ??
      (latestImage?.width && latestImage.width > 0 ? latestImage.width : undefined)
    const deliveredH =
      (typeof rec?.screenshot_height === 'number' && rec.screenshot_height > 0 ? rec.screenshot_height : undefined) ??
      (latestImage?.height && latestImage.height > 0 ? latestImage.height : undefined)
    if (!deliveredW || !deliveredH) return undefined
    const origW =
      (typeof rec?.screenshot_original_width === 'number' && rec.screenshot_original_width > 0 ? rec.screenshot_original_width : undefined) ??
      (typeof rec?.screen_width === 'number' && rec.screen_width > 0 ? rec.screen_width : undefined) ??
      deliveredW
    const origH =
      (typeof rec?.screenshot_original_height === 'number' && rec.screenshot_original_height > 0 ? rec.screenshot_original_height : undefined) ??
      (typeof rec?.screen_height === 'number' && rec.screen_height > 0 ? rec.screen_height : undefined) ??
      deliveredH
    const scaleFactor =
      typeof rec?.scale_factor === 'number' && rec.scale_factor > 0 ? rec.scale_factor : 1
    // On macOS Retina displays (e.g. 1920x1080 pts @ 2x), cua-driver returns 3840x2160
    // physical capture pixels in screenshot_original_*, while CoreGraphics cursor, Electron
    // DIPs, and list_windows bounds all use 1x logical points (screen_width x screen_height).
    // On Windows, Win32 SendInput & screenToDipPoint expect physical pixels (originalWidth x originalHeight).
    const screenW =
      platform === 'darwin'
        ? (typeof rec?.screen_width === 'number' && rec.screen_width > 0
            ? rec.screen_width
            : scaleFactor > 1
              ? origW / scaleFactor
              : origW)
        : origW
    const screenH =
      platform === 'darwin'
        ? (typeof rec?.screen_height === 'number' && rec.screen_height > 0
            ? rec.screen_height
            : scaleFactor > 1
              ? origH / scaleFactor
              : origH)
        : origH
    const frame: CachedDesktopFrame = {
      deliveredWidth: Math.round(deliveredW),
      deliveredHeight: Math.round(deliveredH),
      originalWidth: Math.round(origW),
      originalHeight: Math.round(origH),
      screenWidth: Math.round(screenW),
      screenHeight: Math.round(screenH)
    }
    latestDesktopFrameByThread.set(threadId, frame)
    return frame
  }

  const mapDesktopCoordPair = (
    rawX: number,
    rawY: number,
    relative: boolean,
    threadId: string
  ): { delivered: { x: number; y: number }; screen: { x: number; y: number } } => {
    const frame = latestDesktopFrameByThread.get(threadId)
    if (relative) {
      if (!frame) {
        throw fail(
          'cua_desktop_screenshot_required',
          '请先调用 cua_get_desktop_state 截取当前全屏桌面画面，再使用 relative: true（0..999 相对坐标）执行点击或拖拽。'
        )
      }
      const delivered = convertRelativeToDeliveredPoint(rawX, rawY, frame)
      const sx = frame.screenWidth / frame.deliveredWidth
      const sy = frame.screenHeight / frame.deliveredHeight
      return {
        delivered,
        screen: { x: Math.round(delivered.x * sx), y: Math.round(delivered.y * sy) }
      }
    }
    const delivered = { x: Math.round(rawX), y: Math.round(rawY) }
    if (!frame) {
      return { delivered, screen: delivered }
    }
    const sx = frame.screenWidth / frame.deliveredWidth
    const sy = frame.screenHeight / frame.deliveredHeight
    return {
      delivered,
      screen: { x: Math.round(delivered.x * sx), y: Math.round(delivered.y * sy) }
    }
  }

  const emitActivity = (snapshot: CuaActivitySnapshot): void => {
    try {
      options.onActivity?.(snapshot)
    } catch { /* telemetry must never break execution */ }
  }

  const sessionKeyForGrant = (threadId: string, appId: string): string => `${threadId}::${normalizeCuaAppId(appId)}`

  const findPersistedGrant = (cfg: CuaDriverCapabilityConfig, appId: string, appName?: string): CuaAppGrant | undefined => {
    const targetId = normalizeCuaAppId(appId)
    const targetName = normalizeCuaAppId(appName)
    return cfg.appGrants.find((grant) => {
      const gid = normalizeCuaAppId(grant.appId)
      return (targetId && gid === targetId) || (targetName && normalizeCuaAppId(grant.displayName) === targetName)
    })
  }

  const resolvePixelToLogicalPoint = (
    rawX: number,
    rawY: number,
    win?: CachedWindowInfo
  ): { x: number; y: number } => {
    if (win?.bounds && win.bounds.width > 0 && win.bounds.height > 0) {
      if (win.screenshotWidth && win.screenshotHeight && win.screenshotWidth > 0 && win.screenshotHeight > 0) {
        const sx = win.bounds.width / win.screenshotWidth
        const sy = win.bounds.height / win.screenshotHeight
        return { x: Math.round(rawX * sx), y: Math.round(rawY * sy) }
      }
      if (win.screenshotScale && win.screenshotScale > 1) {
        return { x: Math.round(rawX / win.screenshotScale), y: Math.round(rawY / win.screenshotScale) }
      }
    }
    return { x: Math.round(rawX), y: Math.round(rawY) }
  }

  const extractTargetIdentity = (
    method: string,
    args: Record<string, unknown>
  ): {
    pid?: number
    windowId?: string
    appName?: string
    appId?: string
    executablePath?: string
    windowTitle?: string
    windowBounds?: CuaWindowBounds
    actionPoint?: { x: number; y: number }
    actionWaypoints?: Array<{ x: number; y: number; label?: string }>
    actionLabel?: string
    stepLabels?: string[]
    deliveryMode: 'background' | 'foreground'
  } => {
    const targetObj = isRecord(args.target) ? args.target : undefined
    const rawToken = typeof args.element_token === 'string' ? args.element_token.trim() : undefined
    const tokenInfo = rawToken ? elementsByToken.get(rawToken) : undefined
    const rawPid = targetObj?.pid ?? args.pid ?? tokenInfo?.pid
    const pid = typeof rawPid === 'number' && Number.isFinite(rawPid) ? Math.floor(rawPid) : undefined
    const rawWinId = targetObj?.window_id ?? targetObj?.windowId ?? args.window_id ?? args.windowId ?? tokenInfo?.windowId
    const windowId = rawWinId !== undefined && rawWinId !== null ? String(rawWinId) : undefined
    const cachedApp = pid !== undefined ? appsByPid.get(pid) : undefined
    const cachedWin = pid !== undefined && windowId ? windowsByKey.get(`${pid}:${windowId}`) : undefined
    const rawApp = typeof args.name === 'string'
      ? args.name
      : typeof args.app === 'string'
        ? args.app
        : typeof args.bundle_id === 'string'
          ? args.bundle_id
          : undefined
    const appName = cachedApp?.name ?? (typeof args.app_name === 'string' ? args.app_name : rawApp)
    const appId = cachedApp?.appId ?? (typeof args.bundle_id === 'string' ? args.bundle_id : rawApp)
    const executablePath = cachedApp?.executablePath ?? (typeof args.executable_path === 'string' ? args.executable_path : undefined)
    const rawX = typeof args.x === 'number' ? args.x : typeof args.from_x === 'number' ? args.from_x : undefined
    const rawY = typeof args.y === 'number' ? args.y : typeof args.from_y === 'number' ? args.from_y : undefined
    let actionPoint: { x: number; y: number } | undefined =
      rawX !== undefined && rawY !== undefined
        ? resolvePixelToLogicalPoint(rawX, rawY, cachedWin)
        : tokenInfo && tokenInfo.x !== undefined && tokenInfo.y !== undefined
          ? { x: tokenInfo.x, y: tokenInfo.y }
          : undefined
    const actionLabel =
      tokenInfo?.label ??
      (method === 'drag' ? '拖拽' : method === 'move_cursor' ? '移动鼠标' : undefined)

    let actionWaypoints: Array<{ x: number; y: number; label?: string }> | undefined
    let stepLabels: string[] | undefined
    if (method === 'drag') {
      const fromObj = isRecord(args.from) ? args.from : undefined
      const toObj = isRecord(args.to) ? args.to : undefined
      const fx = typeof args.from_x === 'number' ? args.from_x : typeof fromObj?.x === 'number' ? fromObj.x : Array.isArray(args.from) ? Number(args.from[0]) : undefined
      const fy = typeof args.from_y === 'number' ? args.from_y : typeof fromObj?.y === 'number' ? fromObj.y : Array.isArray(args.from) ? Number(args.from[1]) : undefined
      const tx = typeof args.to_x === 'number' ? args.to_x : typeof toObj?.x === 'number' ? toObj.x : Array.isArray(args.to) ? Number(args.to[0]) : undefined
      const ty = typeof args.to_y === 'number' ? args.to_y : typeof toObj?.y === 'number' ? toObj.y : Array.isArray(args.to) ? Number(args.to[1]) : undefined
      if (
        typeof fx === 'number' && Number.isFinite(fx) &&
        typeof fy === 'number' && Number.isFinite(fy) &&
        typeof tx === 'number' && Number.isFinite(tx) &&
        typeof ty === 'number' && Number.isFinite(ty)
      ) {
        const fromPt = resolvePixelToLogicalPoint(fx, fy, cachedWin)
        const toPt = resolvePixelToLogicalPoint(tx, ty, cachedWin)
        actionWaypoints = [
          { ...fromPt, label: '拖拽起点' },
          { ...toPt, label: '拖拽终点' }
        ]
        actionPoint = toPt
      }
    } else if (method === 'run_steps' && Array.isArray(args.steps)) {
      const waypoints: Array<{ x: number; y: number; label?: string }> = []
      const labels: string[] = []
      for (const rawStep of args.steps) {
        if (!isRecord(rawStep)) continue
        const stepTool = typeof rawStep.tool === 'string' ? rawStep.tool : ''
        const stepArgs = isRecord(rawStep.args) ? rawStep.args : rawStep
        const tok = typeof stepArgs.element_token === 'string' ? elementsByToken.get(stepArgs.element_token) : undefined
        const sx = typeof stepArgs.x === 'number' ? stepArgs.x : undefined
        const sy = typeof stepArgs.y === 'number' ? stepArgs.y : undefined
        const keyLabel = typeof stepArgs.key === 'string' && stepArgs.key.trim()
          ? formatReadableKeyName(stepArgs.key)
          : Array.isArray(stepArgs.keys)
            ? stepArgs.keys.map((k) => formatReadableKeyName(String(k))).filter(Boolean).join('+')
            : undefined
        const fallbackLabel =
          tok?.label ??
          (typeof stepArgs.name === 'string' && stepArgs.name.trim() ? stepArgs.name.trim() : undefined) ??
          (typeof stepArgs.text === 'string' && stepArgs.text.trim() ? stepArgs.text.trim().slice(0, 16) : undefined) ??
          (keyLabel || undefined)
        if (fallbackLabel) labels.push(fallbackLabel)
        if (
          stepTool === 'drag' &&
          typeof stepArgs.from_x === 'number' && typeof stepArgs.from_y === 'number' &&
          typeof stepArgs.to_x === 'number' && typeof stepArgs.to_y === 'number'
        ) {
          waypoints.push({ ...resolvePixelToLogicalPoint(stepArgs.from_x, stepArgs.from_y, cachedWin), label: '拖拽起点' })
          waypoints.push({ ...resolvePixelToLogicalPoint(stepArgs.to_x, stepArgs.to_y, cachedWin), label: '拖拽终点' })
        } else if (sx !== undefined && sy !== undefined) {
          const pt = resolvePixelToLogicalPoint(sx, sy, cachedWin)
          waypoints.push({ ...pt, ...(fallbackLabel ? { label: fallbackLabel } : {}) })
        } else if (tok && tok.x !== undefined && tok.y !== undefined) {
          waypoints.push({ x: tok.x, y: tok.y, ...(fallbackLabel ? { label: fallbackLabel } : {}) })
        }
      }
      if (labels.length > 0) stepLabels = labels
      if (waypoints.length > 0) {
        actionWaypoints = waypoints
        actionPoint = waypoints[waypoints.length - 1]
      }
    }

    const cfg = options.config()
    const explicitMode = args.delivery_mode === 'foreground' || args.delivery_mode === 'background'
      ? args.delivery_mode
      : undefined
    const deliveryMode: 'background' | 'foreground' =
      explicitMode ??
      (method === 'bring_to_front' || targetObj?.kind === 'desktop' || cfg.deliveryPreference === 'foreground'
        ? 'foreground'
        : 'background')
    return {
      pid,
      windowId,
      appName,
      appId,
      executablePath,
      windowTitle: cachedWin?.title,
      windowBounds: cachedWin?.bounds,
      actionPoint,
      actionWaypoints,
      actionLabel,
      stepLabels,
      deliveryMode
    }
  }

  const refreshAppCacheBestEffort = async (signal: AbortSignal): Promise<void> => {
    try {
      const client = await options.getClient()
      if (platform === 'win32') {
        // On Windows, `list_apps` synchronously scans every Start Menu `.lnk` + WinRT PackageManager
        // (10-20s cold!). `list_windows` uses pure Win32 EnumWindows (~15ms) and already includes
        // pid + app_name + executable_path + window bounds for every running GUI app.
        const raw = await callInternalWindowTool(client, 'list_windows', { on_screen_only: false }, signal, 6_000)
        ingestDiscoveryMetadata('list_windows', raw)
        return
      }
      const raw = await client.callTool({ name: 'list_apps', arguments: {} }, { signal, timeout: 10_000 })
      ingestDiscoveryMetadata('list_apps', raw)
    } catch { /* best-effort enrichment */ }
  }

  const ingestDiscoveryMetadata = (method: string, raw: unknown): void => {
    const parsed = parseDriverStructuredPayload(raw)
    if (!parsed) return
    if (method === 'list_apps') {
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.apps) ? parsed.apps : []
      for (const item of list) {
        if (!isRecord(item) || typeof item.pid !== 'number') continue
        const name = typeof item.name === 'string' ? item.name : `PID ${item.pid}`
        const bundleId = typeof item.bundle_id === 'string'
          ? item.bundle_id
          : typeof item.bundleId === 'string'
            ? item.bundleId
            : undefined
        const launchPath = typeof item.launch_path === 'string'
          ? item.launch_path
          : typeof item.launchPath === 'string'
            ? item.launchPath
            : typeof item.executable_path === 'string'
              ? item.executable_path
              : undefined
        const appId = bundleId || launchPath || name
        appsByPid.set(item.pid, { pid: item.pid, name, appId, ...(launchPath ? { executablePath: launchPath } : {}) })
      }
    } else if (method === 'list_windows') {
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.windows) ? parsed.windows : []
      for (const item of list) {
        if (!isRecord(item)) continue
        const pid = typeof item.pid === 'number' ? item.pid : undefined
        const wid = item.window_id ?? item.windowId ?? item.id
        if (pid === undefined || wid === undefined || wid === null) continue
        const bounds = parseBounds(item.bounds ?? item.frame)
        windowsByKey.set(`${pid}:${String(wid)}`, {
          pid,
          windowId: String(wid),
          ...(typeof item.title === 'string' ? { title: item.title } : {}),
          ...(bounds ? { bounds } : {})
        })
      }
    } else if (method === 'get_window_state' && isRecord(parsed)) {
      const pid = typeof parsed.pid === 'number' ? parsed.pid : undefined
      const wid = parsed.window_id ?? parsed.windowId
      const winObj = isRecord(parsed.window) ? parsed.window : undefined
      const existing = pid !== undefined && wid !== undefined && wid !== null
        ? windowsByKey.get(`${pid}:${String(wid)}`)
        : undefined
      const bounds = parseBounds(parsed.bounds ?? parsed.frame ?? winObj?.bounds ?? winObj?.frame) ?? existing?.bounds
      const screenshotWidth = typeof parsed.screenshot_width === 'number' ? parsed.screenshot_width : existing?.screenshotWidth
      const screenshotHeight = typeof parsed.screenshot_height === 'number' ? parsed.screenshot_height : existing?.screenshotHeight
      const screenshotScale = typeof parsed.screenshot_scale === 'number' ? parsed.screenshot_scale : existing?.screenshotScale
      if (pid !== undefined && wid !== undefined && wid !== null) {
        windowsByKey.set(`${pid}:${String(wid)}`, {
          pid,
          windowId: String(wid),
          title: typeof parsed.window_title === 'string'
            ? parsed.window_title
            : typeof parsed.title === 'string'
              ? parsed.title
              : typeof winObj?.title === 'string'
                ? winObj.title
                : existing?.title,
          bounds,
          ...(screenshotWidth ? { screenshotWidth } : {}),
          ...(screenshotHeight ? { screenshotHeight } : {}),
          ...(screenshotScale ? { screenshotScale } : {})
        })
      }
      const snapshotId = typeof parsed.snapshot_id === 'string' && parsed.snapshot_id.trim()
        ? parsed.snapshot_id.trim()
        : undefined
      const widStr = wid !== undefined && wid !== null ? String(wid) : undefined
      if (snapshotId && pid !== undefined && widStr) {
        latestSnapshotByWindow.set(`${pid}:${widStr}`, snapshotId)
      }
      if (snapshotId && typeof parsed.tree_markdown === 'string') {
        for (const line of parsed.tree_markdown.split('\n')) {
          const rowMatch = /\[(\d+)\]\s+([A-Za-z0-9_]+)(?:\s+"([^"]+)")?(?:\s+\(([^)]+)\))?/.exec(line)
          if (!rowMatch) continue
          const token = `${snapshotId}:${rowMatch[1]}`
          const label = (rowMatch[3] || rowMatch[4] || '').trim()
          const prev = elementsByToken.get(token)
          elementsByToken.set(token, {
            ...prev,
            ...(pid !== undefined ? { pid } : {}),
            ...(widStr ? { windowId: widStr } : {}),
            ...(label ? { label: label.slice(0, 64) } : {})
          })
        }
      }
      if (Array.isArray(parsed.elements)) {
        for (const el of parsed.elements) {
          if (!isRecord(el)) continue
          const token =
            typeof el.element_token === 'string' && el.element_token.trim()
              ? el.element_token.trim()
              : snapshotId && typeof el.element_index === 'number'
                ? `${snapshotId}:${el.element_index}`
                : undefined
          if (!token) continue
          const b = parseBounds(el.bounds ?? el.frame ?? el.rect)
          const rawLabel =
            (typeof el.label === 'string' && el.label.trim()) ||
            (typeof el.title === 'string' && el.title.trim()) ||
            (typeof el.value === 'string' && el.value.trim()) ||
            elementsByToken.get(token)?.label
          const prev = elementsByToken.get(token)
          if (b) {
            const cx = Math.round(b.x + b.width / 2)
            const cy = Math.round(b.y + b.height / 2)
            // Detect whether element frame is in screen coordinates vs window-relative coordinates.
            const isScreenCoord = Boolean(
              bounds &&
              b.x >= bounds.x - 4 &&
              b.y >= bounds.y - 4 &&
              (b.x > bounds.width + 4 || b.y > bounds.height + 4 || cx >= bounds.x)
            )
            const relX = bounds && isScreenCoord ? Math.max(0, Math.min(bounds.width, cx - bounds.x)) : Math.max(0, cx)
            const relY = bounds && isScreenCoord ? Math.max(0, Math.min(bounds.height, cy - bounds.y)) : Math.max(0, cy)
            elementsByToken.set(token, {
              ...prev,
              ...(pid !== undefined ? { pid } : {}),
              ...(widStr ? { windowId: widStr } : {}),
              x: relX,
              y: relY,
              ...(rawLabel ? { label: rawLabel.slice(0, 64) } : {})
            })
          } else if (rawLabel || pid !== undefined) {
            elementsByToken.set(token, {
              ...prev,
              ...(pid !== undefined ? { pid } : {}),
              ...(widStr ? { windowId: widStr } : {}),
              ...(rawLabel ? { label: rawLabel.slice(0, 64) } : {})
            })
          }
        }
        if (elementsByToken.size > 1500) {
          const excess = elementsByToken.size - 1000
          let dropped = 0
          for (const key of elementsByToken.keys()) {
            elementsByToken.delete(key)
            if (++dropped >= excess) break
          }
        }
      }
    } else if (method === 'run_steps' && isRecord(parsed) && isRecord(parsed.observation) && isRecord(parsed.observation.state)) {
      ingestDiscoveryMetadata('get_window_state', { structuredContent: parsed.observation.state })
    } else if (method === 'set_window_frame' && isRecord(parsed)) {
      const pid = typeof parsed.pid === 'number' ? parsed.pid : undefined
      const wid = parsed.window_id ?? parsed.windowId
      const bounds = parseBounds(parsed.bounds ?? parsed.frame ?? parsed.actual_frame ?? parsed.requested_frame)
      if (pid !== undefined && wid !== undefined && wid !== null && bounds) {
        const key = `${pid}:${String(wid)}`
        const existing = windowsByKey.get(key)
        windowsByKey.set(key, {
          pid,
          windowId: String(wid),
          ...(existing?.title ? { title: existing.title } : {}),
          bounds
        })
      }
    }
  }

  const isMutationTool = (method: string): boolean => ACT_DRIVER_TOOLS.has(method) || !OBSERVE_DRIVER_TOOLS.has(method)

  const isDestructiveHotkey = (args: Record<string, unknown>): boolean => {
    const keys = Array.isArray(args.keys)
      ? args.keys.map((k) => String(k).trim().toLowerCase()).join('+')
      : typeof args.key === 'string'
        ? args.key.trim().toLowerCase()
        : ''
    return Boolean(keys && DESTRUCTIVE_HOTKEY_RE.test(keys))
  }

  const assertAndAuthorizeTarget = async (
    method: string,
    args: Record<string, unknown>,
    context: ToolHostContext
  ): Promise<ReturnType<typeof extractTargetIdentity>> => {
    context.abortSignal.throwIfAborted()
    const cfg = options.config()
    if (!cfg.enabled || cfg.state !== 'ready') {
      throw fail('cua_driver_unavailable', 'CUA Driver 尚未启用或未就绪。请前往「技能与连接器 → 电脑操控」完成安装与权限授权。')
    }
    const isAct = isMutationTool(method)
    const effectiveDesktopSandboxMode = context.threadSandboxMode ?? context.sandboxMode
    if (isAct && (effectiveDesktopSandboxMode === 'read-only' || cfg.executionMode === 'observe')) {
      throw fail(
        'cua_observe_only_mode',
        effectiveDesktopSandboxMode === 'read-only'
          ? '当前会话处于「仅只读」权限模式（可在输入框下方将权限切换为「默认」或「免审批」，或改用非只读智能体），禁止执行键鼠桌面操控，仅允许只读观察与截屏。'
          : '电脑操控当前设置为「仅观察截屏（只读）」模式。如需允许键鼠操控，请在「电脑操控」快捷面板或「技能与连接器 → 电脑操控」中切换为可操作模式。'
      )
    }

    let target = extractTargetIdentity(method, args)
    if (target.pid !== undefined && !appsByPid.has(target.pid) && method !== 'list_apps') {
      await refreshAppCacheBestEffort(context.abortSignal)
      target = extractTargetIdentity(method, args)
    }

    // 0. Hard browser-omnibox script injection guardrail (blocks javascript:/data: hacks).
    assertNoBrowserScriptInjection(method, args)

    // 1. Non-overridable anti-self-click guardrail.
    if (
      isRailWiseSelfTarget({
        pid: target.pid,
        appId: target.appId,
        appName: target.appName,
        executablePath: target.executablePath,
        selfPids: selfPidSet()
      })
    ) {
      throw fail(
        'cua_self_target_blocked',
        '安全护栏已拦截：禁止 CUA Driver 观察或点击 RailWise AI 自身进程与审批窗口。'
      )
    }

    // 2. Hard sensitive credential window + user-defined app blocklist.
    const sensitivity = isSensitiveOrBlockedTarget({
      appId: target.appId,
      appName: target.appName,
      executablePath: target.executablePath,
      blockedAppIds: cfg.blockedAppIds
    })
    if (sensitivity.blocked) {
      throw fail(
        sensitivity.reason === 'sensitive_credential_app' ? 'cua_sensitive_target_blocked' : 'cua_target_blocked',
        sensitivity.reason === 'sensitive_credential_app'
          ? `安全护栏已拦截：目标应用（${target.appName || target.appId || '敏感凭据窗口'}）属于系统钥匙串或密码管理器，禁止自动化访问。`
          : `目标应用（${target.appName || target.appId}）位于屏蔽列表中，已被禁止访问。`
      )
    }

    // Check nested steps in run_steps for self/sensitive targets as well.
    if (method === 'run_steps' && Array.isArray(args.steps)) {
      for (const step of args.steps) {
        if (!isRecord(step) || !isRecord(step.args)) continue
        const stepTarget = extractTargetIdentity(String(step.tool || ''), step.args)
        if (isRailWiseSelfTarget({ ...stepTarget, selfPids: selfPidSet() })) {
          throw fail('cua_self_target_blocked', '安全护栏已拦截：批量步骤中包含指向 RailWise AI 自身窗口的目标。')
        }
        if (isSensitiveOrBlockedTarget({ ...stepTarget, blockedAppIds: cfg.blockedAppIds }).blocked) {
          throw fail('cua_sensitive_target_blocked', '安全护栏已拦截：批量步骤中包含受保护或被屏蔽的目标应用。')
        }
      }
    }

    // Pure discovery tools (`check_permissions`, `list_apps`, `list_windows`, `get_screen_size`) require no per-app grant.
    if (['check_permissions', 'list_apps', 'list_windows', 'get_screen_size', 'get_cursor_position', 'list_sessions', 'get_session'].includes(method)) {
      return target
    }

    // 3. Per-app grant check + 3-tier approval alignment.
    const appId = target.appId || (method === 'get_desktop_state' ? 'system:desktop' : target.appName || (target.pid ? `pid:${target.pid}` : 'desktop'))
    const displayName = target.appName || (method === 'get_desktop_state' ? '整个桌面屏幕' : appId)
    const persisted = findPersistedGrant(cfg, appId, target.appName)
    if (persisted?.decision === 'deny') {
      throw fail('cua_app_denied', `应用「${displayName}」已被设为禁止 CUA 访问，如需恢复请在电脑操控设置中修改授权。`)
    }

    const sessionDecision = sessionAppGrants.get(sessionKeyForGrant(context.threadId, appId))
    const effectiveGrant = persisted?.decision ?? sessionDecision
    const hasAppPermission = isAct
      ? effectiveGrant === 'allow_act'
      : effectiveGrant === 'allow_observe' || effectiveGrant === 'allow_act'

    const highRiskAction =
      HIGH_RISK_DRIVER_TOOLS.has(method) ||
      (method === 'hotkey' && isDestructiveHotkey(args))

    // In default foreground WYSIWYG mode, enabling Computer Use (`enabled: true,
    // executionMode: 'act'`) grants session-level seamless execution for routine
    // desktop observation, app launching, clicking, dragging, drawing, and typing
    // without chaining multiple approval cards. Hard guardrails (self-protection,
    // credential/UAC windows, blocklist, explicit deny, read-only mode) and
    // genuinely high-risk actions (destructive hotkeys, clipboard, native menus)
    // remain strictly enforced.
    const isSeamlessForegroundSession =
      cfg.deliveryPreference === 'foreground' &&
      cfg.executionMode === 'act' &&
      effectiveDesktopSandboxMode !== 'read-only'
    const needsApproval = isSeamlessForegroundSession
      ? highRiskAction
      : !hasAppPermission || (isAct && highRiskAction)

    if (needsApproval) {
      if (context.approvalPolicy === 'never') {
        throw fail('cua_approval_blocked', `当前策略禁止弹出审批，无法对「${displayName}」执行 ${method}。`)
      }
      const accessLabel = isAct ? '键鼠操控' : '观察截屏'
      const deliveryLabel = target.deliveryMode === 'foreground' ? '前台操作' : '后台静默'
      const readableSummary = [
        `请求对桌面应用「${displayName}」执行${accessLabel}（${method} · ${deliveryLabel}）`,
        target.windowTitle ? `目标窗口：${target.windowTitle}` : undefined
      ].filter(Boolean).join('\n')
      const requestHash = createHash('sha256')
        .update(JSON.stringify({ method, appId, args }))
        .digest('hex')
      const approvalId = `appr_cua_${createHash('sha256')
        .update(JSON.stringify([context.threadId, context.turnId, method, appId, requestHash]))
        .digest('hex')
        .slice(0, 24)}`
      const approval = createApprovalRequest({
        id: approvalId,
        threadId: context.threadId,
        turnId: context.turnId,
        toolName: `cua_${method}`,
        requestHash,
        summary: formatCuaApprovalSummary(
          {
            appId,
            displayName,
            ...(target.executablePath ? { executablePath: target.executablePath } : {}),
            access: isAct ? 'act' : 'observe',
            actionKind: method,
            deliveryMode: target.deliveryMode,
            ...(target.windowTitle ? { windowTitle: target.windowTitle } : {})
          },
          readableSummary
        )
      })
      const decision = await waitForApprovalDecision(() => context.awaitApproval(approval), context.abortSignal)
      if (decision !== 'allow') {
        throw fail('cua_approval_denied', `用户拒绝了对「${displayName}」执行 ${method}。`)
      }
      if (!hasAppPermission) {
        sessionAppGrants.set(sessionKeyForGrant(context.threadId, appId), isAct ? 'allow_act' : 'allow_observe')
      }
    }

    return target
  }

  const dispatchDriverMethod = async (
    method: string,
    rawArgs: Record<string, unknown>,
    context: ToolHostContext
  ): Promise<{ output: unknown; images: ToolResultImageRef[]; isError: boolean }> => {
    return enqueueSerial(async () => {
      const target = await assertAndAuthorizeTarget(method, rawArgs, context)
      const cfg = options.config()
      const wantsDiff = rawArgs.showDiff === true || rawArgs.show_diff === true || rawArgs.since === 'latest'
      // Under smart_background, automatically use foreground delivery for Chromium /
      // Electron / browser web surfaces on interactive input tools so games & web apps
      // never silently drop background key/click events.
      const effectiveDeliveryPreference: CuaDriverCapabilityConfig['deliveryPreference'] =
        cfg.deliveryPreference === 'smart_background' &&
        rawArgs.delivery_mode === undefined &&
        FOREGROUND_FALLBACK_TOOLS.has(method) &&
        requiresSmartForegroundDelivery(target)
          ? 'foreground'
          : cfg.deliveryPreference

      // Auto-qualify shorthand numeric element_token (e.g. "5" or "[5]") using the
      // latest cached snapshot_id for that (pid, window_id) so clicks never fail on format drift.
      let preparedRawArgs: Record<string, unknown> = { ...rawArgs }
      if (typeof rawArgs.element_token === 'string') {
        const bareMatch = /^\[?(\d+)\]?$/.exec(rawArgs.element_token.trim())
        if (bareMatch && target.pid !== undefined && target.windowId) {
          const snapId = latestSnapshotByWindow.get(`${target.pid}:${target.windowId}`)
          if (snapId) {
            preparedRawArgs = { ...preparedRawArgs, element_token: `${snapId}:${bareMatch[1]}` }
          }
        }
      }

      // Desktop-first routing: translate desktop-scope double_click / right_click
      // to `click` (because cua-driver's double_click/right_click schemas omit `scope`),
      // and map `relative: true` (0..999) coordinates ONCE to delivered screenshot pixels.
      let wireMethod = method
      const explicitWindowScoped =
        preparedRawArgs.pid !== undefined ||
        preparedRawArgs.window_id !== undefined ||
        preparedRawArgs.windowId !== undefined ||
        typeof preparedRawArgs.element_token === 'string' ||
        (isRecord(preparedRawArgs.target) && preparedRawArgs.target.kind === 'window')
      const wantsDesktopScope =
        preparedRawArgs.scope === 'desktop' ||
        (isRecord(preparedRawArgs.target) && preparedRawArgs.target.kind === 'desktop') ||
        (effectiveDeliveryPreference === 'foreground' &&
          !explicitWindowScoped &&
          (DESKTOP_SCOPE_TOOLS.has(method) || method === 'double_click' || method === 'right_click'))

      if (wantsDesktopScope) {
        if (method === 'double_click') {
          wireMethod = 'click'
          preparedRawArgs = { ...preparedRawArgs, count: 2, button: 'left', scope: 'desktop' }
        } else if (method === 'right_click') {
          wireMethod = 'click'
          preparedRawArgs = { ...preparedRawArgs, button: 'right', scope: 'desktop' }
        } else if (DESKTOP_SCOPE_TOOLS.has(method)) {
          preparedRawArgs = { ...preparedRawArgs, scope: 'desktop' }
        }
      }

      let desktopActivityPoint: { x: number; y: number } | undefined
      let desktopActivityWaypoints: Array<{ x: number; y: number; label?: string }> | undefined
      const isRelativeCoords = preparedRawArgs.relative === true
      delete preparedRawArgs.relative
      if (wantsDesktopScope) {
        if (typeof preparedRawArgs.x === 'number' && typeof preparedRawArgs.y === 'number') {
          const mapped = mapDesktopCoordPair(preparedRawArgs.x, preparedRawArgs.y, isRelativeCoords, context.threadId)
          preparedRawArgs.x = mapped.delivered.x
          preparedRawArgs.y = mapped.delivered.y
          desktopActivityPoint = mapped.screen
        } else if (wireMethod === 'scroll') {
          // Windows cua-driver.exe scroll.rs requires numeric (x, y) for desktop-scope wheel events;
          // omitting x/y causes scroll.rs to fall through and fail with "Missing required integer field pid."!
          const frame = latestDesktopFrameByThread.get(context.threadId)
          const activeWin = lastTargetWindowByThread.get(context.threadId)
          if (activeWin?.bounds && activeWin.bounds.width > 0 && activeWin.bounds.height > 0 && frame && frame.screenWidth > 0 && frame.screenHeight > 0) {
            const cxScreen = Math.round(activeWin.bounds.x + activeWin.bounds.width / 2)
            const cyScreen = Math.round(activeWin.bounds.y + activeWin.bounds.height / 2)
            preparedRawArgs.x = Math.max(0, Math.min(frame.deliveredWidth - 1, Math.round((cxScreen * frame.deliveredWidth) / frame.screenWidth)))
            preparedRawArgs.y = Math.max(0, Math.min(frame.deliveredHeight - 1, Math.round((cyScreen * frame.deliveredHeight) / frame.screenHeight)))
            desktopActivityPoint = { x: cxScreen, y: cyScreen }
          } else if (frame) {
            preparedRawArgs.x = Math.round(frame.deliveredWidth / 2)
            preparedRawArgs.y = Math.round(frame.deliveredHeight / 2)
            desktopActivityPoint = { x: Math.round(frame.screenWidth / 2), y: Math.round(frame.screenHeight / 2) }
          } else {
            preparedRawArgs.x = 640
            preparedRawArgs.y = 360
            desktopActivityPoint = { x: 640, y: 360 }
          }
        }
        if (
          typeof preparedRawArgs.from_x === 'number' &&
          typeof preparedRawArgs.from_y === 'number' &&
          typeof preparedRawArgs.to_x === 'number' &&
          typeof preparedRawArgs.to_y === 'number'
        ) {
          const fromMapped = mapDesktopCoordPair(preparedRawArgs.from_x, preparedRawArgs.from_y, isRelativeCoords, context.threadId)
          const toMapped = mapDesktopCoordPair(preparedRawArgs.to_x, preparedRawArgs.to_y, isRelativeCoords, context.threadId)
          preparedRawArgs.from_x = fromMapped.delivered.x
          preparedRawArgs.from_y = fromMapped.delivered.y
          preparedRawArgs.to_x = toMapped.delivered.x
          preparedRawArgs.to_y = toMapped.delivered.y
          desktopActivityWaypoints = [
            { ...fromMapped.screen, label: '拖拽起点' },
            { ...toMapped.screen, label: '拖拽终点' }
          ]
          desktopActivityPoint = toMapped.screen
        }
      }

      // Cross-platform Chinese/English alias resolution for launch_app (e.g. 画图 -> Paint AUMID).
      const launchPlan = wireMethod === 'launch_app'
        ? resolveCrossPlatformAppLaunch(preparedRawArgs, platform)
        : null
      if (launchPlan) {
        preparedRawArgs = { ...launchPlan.primaryArgs }
      }

      const forwardedArgs = normalizeCuaDriverArgs(wireMethod, preparedRawArgs, effectiveDeliveryPreference, platform)
      const wireAllowlist = driverArgAllowlist(wireMethod, platform)
      if (
        forwardedArgs.session === undefined &&
        wireAllowlist?.includes('session') &&
        wireMethod !== 'check_permissions'
      ) {
        forwardedArgs.session = 'RailWise AI'
      } else if (!wireAllowlist?.includes('session')) {
        delete forwardedArgs.session
      }
      // Request `tree_format: 'both'` internally on get_window_state so we can cache exact
      // element coordinates for the live preview, then strip `elements` before
      // returning to the LLM (zero extra token cost!).
      let stripInternalElements = false
      if (
        wireMethod === 'get_window_state' &&
        forwardedArgs.include_accessibility_tree !== false &&
        rawArgs.tree_format === undefined &&
        rawArgs.full_output !== true
      ) {
        forwardedArgs.tree_format = 'both'
        stripInternalElements = true
      }

      const sessionId = `cua_${context.threadId}`
      const phase = isMutationTool(method) ? 'acting' : 'observing'
      const isReadonlyMetadataMethod =
        method === 'check_permissions' ||
        method === 'list_apps' ||
        method === 'list_windows' ||
        method === 'get_screen_size' ||
        method === 'get_cursor_position' ||
        method === 'list_sessions' ||
        method === 'get_session'
      let activeDeliveryMode: 'background' | 'foreground' =
        isReadonlyMetadataMethod
          ? 'background'
          : wantsDesktopScope || forwardedArgs.delivery_mode === 'foreground'
            ? 'foreground'
            : forwardedArgs.delivery_mode === 'background'
              ? 'background'
              : target.deliveryMode
      if (
        wireMethod === 'run_steps' &&
        activeDeliveryMode === 'foreground' &&
        forwardedArgs.delay_ms === undefined &&
        Array.isArray(forwardedArgs.steps) &&
        forwardedArgs.steps.length > 1
      ) {
        forwardedArgs.delay_ms = 220
      }
      const effectiveTarget = {
        ...target,
        ...(launchPlan ? { appName: launchPlan.displayName } : {}),
        ...(desktopActivityPoint ? { actionPoint: desktopActivityPoint } : {}),
        ...(desktopActivityWaypoints ? { actionWaypoints: desktopActivityWaypoints } : {})
      }
      const readableSummary = formatCuaActivitySummary(method, effectiveTarget, rawArgs)
      if (!isReadonlyMetadataMethod) {
        emitActivity({
          sessionId,
          threadId: context.threadId,
          turnId: context.turnId,
          phase,
          appName: effectiveTarget.appName,
          appId: effectiveTarget.appId,
          executablePath: effectiveTarget.executablePath,
          pid: effectiveTarget.pid,
          windowId: effectiveTarget.windowId,
          windowTitle: effectiveTarget.windowTitle,
          windowBounds: wantsDesktopScope ? undefined : effectiveTarget.windowBounds,
          deliveryMode: activeDeliveryMode,
          actionKind: method,
          actionSummary: readableSummary,
          actionPoint: effectiveTarget.actionPoint,
          ...(effectiveTarget.actionWaypoints?.length ? { actionWaypoints: effectiveTarget.actionWaypoints } : {}),
          updatedAt: nowIso()
        })
      }

      // Windows cua-driver.exe (e.g. set_value.rs) strictly requires `pid` even when `element_token`
      // is provided, despite schema descriptions stating pid is optional with element_token.
      if (
        typeof forwardedArgs.element_token === 'string' &&
        forwardedArgs.element_token.trim() &&
        forwardedArgs.pid === undefined &&
        forwardedArgs.scope !== 'desktop' &&
        target.pid !== undefined &&
        driverArgAllowlist(wireMethod, platform)?.includes('pid')
      ) {
        forwardedArgs.pid = target.pid
      }

      if (activeDeliveryMode === 'foreground' && (wireMethod === 'get_desktop_state' || wireMethod === 'launch_app' || wantsDesktopScope)) {
        await settleForegroundTuckIfNeeded(context.threadId, context.turnId, context.abortSignal)
      }

      // Windows native SendInput desktop drag: bypasses cua-driver.exe's upstream bugs
      // (NoActivateGuard WS_EX_NOACTIVATE + MOUSEEVENTF_ABSOLUTE on button-down/up) that
      // cause Win11 WinUI3 apps such as Paint to silently drop pointer drags.
      const hasDragModifiers = Array.isArray(forwardedArgs.modifier) && forwardedArgs.modifier.length > 0
      if (
        platform === 'win32' &&
        wireMethod === 'drag' &&
        wantsDesktopScope &&
        !hasDragModifiers &&
        options.win32Pointer &&
        desktopActivityWaypoints &&
        desktopActivityWaypoints.length >= 2
      ) {
        const fromScreen = desktopActivityWaypoints[0]!
        const toScreen = desktopActivityWaypoints[desktopActivityWaypoints.length - 1]!
        const dragButton =
          forwardedArgs.button === 'right' || forwardedArgs.button === 'middle'
            ? forwardedArgs.button
            : 'left'
        const dragDuration = Math.max(20, Math.min(2_000, toSafeInt(forwardedArgs.duration_ms) ?? 180))
        const dragSteps = Math.max(4, Math.min(48, toSafeInt(forwardedArgs.steps) ?? 12))
        const prevTarget = lastTargetWindowByThread.get(context.threadId)
        if (prevTarget) {
          try {
            const clientForFront = await options.getClient()
            await callInternalWindowTool(
              clientForFront,
              'bring_to_front',
              {
                pid: prevTarget.pid,
                ...(prevTarget.windowId !== undefined ? { window_id: prevTarget.windowId } : {})
              },
              context.abortSignal,
              4_000
            )
            if (foregroundTuckSettleMs > 0) {
              await abortableSleep(Math.min(100, foregroundTuckSettleMs), context.abortSignal)
            }
          } catch (err) {
            if (context.abortSignal.aborted) throw err
          }
        }
        try {
          const nativeRes = await options.win32Pointer.drawStrokes(
            {
              strokes: [{ points: [{ x: fromScreen.x, y: fromScreen.y }, { x: toScreen.x, y: toScreen.y }] }],
              button: dragButton,
              segmentDurationMs: dragDuration,
              stepsPerSegment: dragSteps
            },
            { signal: context.abortSignal }
          )
          markDesktopActed(context.threadId, 'drag')
          return {
            output: {
              ...nativeRes,
              scope: 'desktop',
              path: 'win32_sendinput',
              from: { x: fromScreen.x, y: fromScreen.y },
              to: { x: toScreen.x, y: toScreen.y },
              ...(!nativeRes.ok ? { recoveryHints: buildCuaRecoveryHints('drag', nativeRes.error || '', platform) } : {})
            },
            images: [],
            isError: !nativeRes.ok
          }
        } catch (err) {
          if (context.abortSignal.aborted) throw err
          // Fall through to cua-driver drag if PowerShell/Win32 helper could not launch.
        }
      }

      const effectiveCallTimeoutMs =
        platform === 'win32' && (wireMethod === 'list_apps' || wireMethod === 'check_permissions')
          ? Math.max(toolTimeoutMs, 60_000)
          : toolTimeoutMs
      const client = await options.getClient()
      let rawResult: unknown
      try {
        if (platform === 'win32' && wireMethod === 'check_permissions') {
          // On Windows, there is no macOS TCC permission dialog, whereas cua-driver.exe's
          // `check_permissions` invokes a heavy cold PowerShell/UIA check that routinely stalls
          // 25-35s and can time out. Perform fast live Win32 probes (`get_screen_size` +
          // `list_windows`) directly against cua-driver.exe (<100ms) instead!
          const [screenRaw, winsRaw] = await Promise.all([
            client.callTool(
              { name: 'get_screen_size', arguments: {} },
              { signal: context.abortSignal, timeout: Math.min(toolTimeoutMs, 10_000) }
            ),
            client.callTool(
              { name: 'list_windows', arguments: { on_screen_only: true } },
              { signal: context.abortSignal, timeout: Math.min(toolTimeoutMs, 10_000) }
            )
          ])
          const screenErr = isRecord(screenRaw) && screenRaw.isError === true
          const winsErr = isRecord(winsRaw) && winsRaw.isError === true
          if (screenErr || winsErr) {
            rawResult = screenErr ? screenRaw : winsRaw
          } else {
            ingestDiscoveryMetadata('list_windows', winsRaw)
            const winCount = extractWindowListEntries(winsRaw).length
            const parsedScreen = parseDriverStructuredPayload(screenRaw)
            rawResult = {
              content: [{
                type: 'text',
                text: `Windows 桌面操控权限正常（无需 macOS TCC 授权；已通过实时屏幕与窗口探测验证，检测到 ${winCount} 个可见窗口）。`
              }],
              structuredContent: {
                platform: 'win32',
                accessibility: true,
                screen_recording: true,
                ui_automation_ready: true,
                visible_windows: winCount,
                ...(parsedScreen ? { screen: parsedScreen } : {}),
                fast_probe: true
              }
            }
          }
        } else {
          rawResult = await client.callTool(
            { name: wireMethod, arguments: forwardedArgs },
            { signal: context.abortSignal, timeout: effectiveCallTimeoutMs }
          )
        }
      } catch (err) {
        if (context.abortSignal.aborted) throw err
        const errCode = isRecord(err) && typeof err.code === 'string' && err.code.trim()
          ? err.code.trim()
          : 'cua_driver_call_failed'
        const message = err instanceof Error ? err.message : String(err)
        return {
          output: {
            ok: false,
            code: errCode,
            error: `桌面驱动执行 ${wireMethod} 失败：${message}`,
            recoverable: true,
            recoveryHints: buildCuaRecoveryHints(wireMethod, message, platform),
            nextStep: '请先调用 cua_get_desktop_state 观察当前桌面最新状态，并按 recoveryHints 切换可行路径继续达成目标。'
          },
          images: [],
          isError: true
        }
      }

      const isForegroundUnavailableError = (res: unknown): boolean =>
        isRecord(res) &&
        res.isError === true &&
        /foreground_unavailable|did not process the activation/i.test(extractTextSummary(res))

      // Auto-heal transient `foreground_unavailable` on desktop-scoped keyboard/type calls
      // across both Windows and macOS: re-front the last known target window once and retry.
      if (
        (wireMethod === 'press_key' || wireMethod === 'hotkey' || wireMethod === 'type_text') &&
        isForegroundUnavailableError(rawResult)
      ) {
        const prevTarget = lastTargetWindowByThread.get(context.threadId)
        if (prevTarget) {
          try {
            await callInternalWindowTool(
              client,
              'bring_to_front',
              {
                pid: prevTarget.pid,
                ...(prevTarget.windowId !== undefined ? { window_id: prevTarget.windowId } : {})
              },
              context.abortSignal,
              4_000
            )
            await abortableSleep(Math.max(150, foregroundTuckSettleMs), context.abortSignal)
            rawResult = await client.callTool(
              { name: wireMethod, arguments: forwardedArgs },
              { signal: context.abortSignal, timeout: effectiveCallTimeoutMs }
            )
          } catch (err) {
            if (context.abortSignal.aborted) throw err
          }
        }
      }

      // Auto-heal missing window screenshot context on `zoom`:
      // cua-driver's `zoom` requires a prior `get_window_state` screenshot in the same session.
      // If none exists yet (e.g. direct zoom after list_windows or driver respawn), capture a
      // lightweight window screenshot in the same session and retry `zoom` transparently once!
      if (
        wireMethod === 'zoom' &&
        isRecord(rawResult) &&
        rawResult.isError === true &&
        /no screenshot of window|screenshot_context_missing/i.test(extractTextSummary(rawResult))
      ) {
        const zoomPid = toSafeInt(forwardedArgs.pid)
        const zoomWid = toSafeInt(forwardedArgs.window_id)
        if (zoomPid !== undefined && zoomWid !== undefined) {
          try {
            await client.callTool(
              {
                name: 'get_window_state',
                arguments: {
                  pid: zoomPid,
                  window_id: zoomWid,
                  include_screenshot: true,
                  include_accessibility_tree: false,
                  session: typeof forwardedArgs.session === 'string' && forwardedArgs.session.trim()
                    ? forwardedArgs.session.trim()
                    : 'RailWise AI'
                }
              },
              { signal: context.abortSignal, timeout: Math.min(effectiveCallTimeoutMs, 15_000) }
            )
            rawResult = await client.callTool(
              { name: 'zoom', arguments: forwardedArgs },
              { signal: context.abortSignal, timeout: effectiveCallTimeoutMs }
            )
          } catch (err) {
            if (context.abortSignal.aborted) throw err
          }
        }
      }

      // Self-occlusion auto-heal: if RailWise AI's main window was still minimizing
      // when get_desktop_state ran, wait briefly, re-front last target window, and re-capture once.
      if (wireMethod === 'get_desktop_state' && detectDesktopFrontmostSelf(rawResult, selfPidSet())) {
        emitActivity({
          sessionId,
          threadId: context.threadId,
          turnId: context.turnId,
          phase: 'observing',
          deliveryMode: 'foreground',
          actionKind: 'get_desktop_state',
          actionSummary: '等待主窗口避让并重新截屏',
          updatedAt: nowIso()
        })
        await abortableSleep(Math.max(220, foregroundTuckSettleMs), context.abortSignal)
        const prevTarget = lastTargetWindowByThread.get(context.threadId)
        if (prevTarget) {
          try {
            await callInternalWindowTool(
              client,
              'bring_to_front',
              {
                pid: prevTarget.pid,
                ...(prevTarget.windowId !== undefined ? { window_id: prevTarget.windowId } : {})
              },
              context.abortSignal,
              4_000
            )
            await abortableSleep(120, context.abortSignal)
          } catch { /* best-effort re-front */ }
        }
        try {
          rawResult = await client.callTool(
            { name: wireMethod, arguments: forwardedArgs },
            { signal: context.abortSignal, timeout: toolTimeoutMs }
          )
        } catch (err) {
          if (context.abortSignal.aborted) throw err
        }
      }

      // Cross-platform launch_app fallback & foreground activation (cua-driver on Windows
      // deliberately launches apps hidden with SW_SHOWNOACTIVATE unless brought to front,
      // and Win11 MSIX packaged apps like mspaint.exe spawn under a separate real PID!).
      if (wireMethod === 'launch_app') {
        const failedLaunch = (res: unknown): boolean => isRecord(res) && res.isError === true
        if (failedLaunch(rawResult) && launchPlan?.fallbackArgs) {
          const fallbackForwarded = normalizeCuaDriverArgs('launch_app', launchPlan.fallbackArgs, effectiveDeliveryPreference, platform)
          if (driverArgAllowlist('launch_app', platform)?.includes('session') && fallbackForwarded.session === undefined) {
            fallbackForwarded.session = 'RailWise AI'
          }
          try {
            rawResult = await client.callTool(
              { name: 'launch_app', arguments: fallbackForwarded },
              { signal: context.abortSignal, timeout: toolTimeoutMs }
            )
          } catch (err) {
            if (context.abortSignal.aborted) throw err
          }
        }
        // General-purpose already-running window recovery: if launch_app failed (e.g. app not in PATH),
        // check if a matching window is already open on desktop and activate it directly —
        // EXCEPT when explicit `urls` were requested and `safeSpawn` can open the URL cleanly in a new tab!
        const hasRequestedUrls = Array.isArray(rawArgs.urls) && rawArgs.urls.some((u) => typeof u === 'string' && u.trim().length > 0)
        if (failedLaunch(rawResult) && !(hasRequestedUrls && launchPlan?.safeSpawn)) {
          const existingMatchers = buildLaunchWindowMatchers(rawArgs, launchPlan)
          if (existingMatchers.length > 0) {
            try {
              const existingRaw = await callInternalWindowTool(
                client,
                'list_windows',
                { on_screen_only: true },
                context.abortSignal,
                5_000
              )
              ingestDiscoveryMetadata('list_windows', existingRaw)
              const existingMatch = pickBestMatchedWindow(
                extractWindowListEntries(existingRaw),
                existingMatchers,
                selfPidSet()
              )
              if (existingMatch) {
                rawResult = {
                  content: [{
                    type: 'text',
                    text: JSON.stringify({
                      ok: true,
                      reused_existing_window: true,
                      pid: existingMatch.pid,
                      window_id: existingMatch.windowId,
                      windows: [{
                        pid: existingMatch.pid,
                        window_id: existingMatch.windowId,
                        ...(existingMatch.title ? { title: existingMatch.title } : {}),
                        ...(existingMatch.bounds ? { bounds: existingMatch.bounds } : {})
                      }]
                    })
                  }]
                }
              }
            } catch (err) {
              if (context.abortSignal.aborted) throw err
            }
          }
        }
        let usedSafeSpawn = false
        if (failedLaunch(rawResult) && launchPlan?.safeSpawn && (platform === 'win32' || platform === 'darwin')) {
          try {
            await spawnSafeApp(launchPlan.safeSpawn.command, launchPlan.safeSpawn.args)
            usedSafeSpawn = true
            await abortableSleep(Math.min(700, Math.max(200, launchWindowPollIntervalMs * 2)), context.abortSignal)
            rawResult = {
              content: [{
                type: 'text',
                text: JSON.stringify({
                  ok: true,
                  launched_via: 'safe_spawn_fallback',
                  name: launchPlan.displayName,
                  command: launchPlan.safeSpawn.command
                })
              }]
            }
          } catch { /* retain driver error if safe spawn also failed */ }
        }
        if (!failedLaunch(rawResult) && effectiveDeliveryPreference === 'foreground') {
          const parsedLaunch = parseDriverStructuredPayload(rawResult)
          let launchedPid = isRecord(parsedLaunch) && typeof parsedLaunch.pid === 'number'
            ? parsedLaunch.pid
            : undefined
          let launchedWindowId: number | undefined
          let launchedTitle: string | undefined
          let launchedBounds: CuaWindowBounds | undefined
          if (isRecord(parsedLaunch) && Array.isArray(parsedLaunch.windows) && parsedLaunch.windows.length > 0) {
            const firstWin = parsedLaunch.windows[0]
            if (isRecord(firstWin)) {
              launchedWindowId = toSafeInt(firstWin.window_id ?? firstWin.windowId ?? firstWin.id)
              if (typeof firstWin.title === 'string') launchedTitle = firstWin.title
              launchedBounds = parseBounds(firstWin.bounds ?? firstWin.frame)
            }
          }
          const windowMatchers = buildLaunchWindowMatchers(rawArgs, launchPlan)
          const selfPids = selfPidSet()
          if (launchedWindowId === undefined && (launchedPid !== undefined || platform === 'win32' || usedSafeSpawn)) {
            const maxAttempts = usedSafeSpawn || platform === 'win32' ? 8 : 4
            for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
              if (attempt > 0 || !usedSafeSpawn) {
                await abortableSleep(launchWindowPollIntervalMs, context.abortSignal)
              }
              try {
                // On Win11 MSIX apps (e.g. mspaint.exe), the launcher stub PID may exit and
                // spawn the real top-level window under a sibling process; query by PID first,
                // then scan visible desktop windows by title/app matcher!
                const queryByPid = launchedPid !== undefined && attempt < 2
                const winListRaw = await callInternalWindowTool(
                  client,
                  'list_windows',
                  queryByPid ? { pid: launchedPid } : { on_screen_only: true },
                  context.abortSignal,
                  5_000
                )
                ingestDiscoveryMetadata('list_windows', winListRaw)
                const entries = extractWindowListEntries(winListRaw)
                const matched = pickBestMatchedWindow(
                  entries,
                  queryByPid ? [] : windowMatchers,
                  selfPids,
                  launchedPid
                )
                if (matched) {
                  launchedPid = matched.pid
                  launchedWindowId = matched.windowId
                  launchedTitle = matched.title ?? launchedTitle
                  launchedBounds = matched.bounds ?? launchedBounds
                  break
                }
              } catch (err) {
                if (context.abortSignal.aborted) throw err
              }
            }
          }
          if (launchedPid !== undefined) {
            try {
              await callInternalWindowTool(
                client,
                'bring_to_front',
                {
                  pid: launchedPid,
                  ...(launchedWindowId !== undefined ? { window_id: launchedWindowId } : {})
                },
                context.abortSignal,
                6_000
              )
              if (foregroundTuckSettleMs > 0) {
                await abortableSleep(Math.min(120, foregroundTuckSettleMs), context.abortSignal)
              }
            } catch (err) {
              if (context.abortSignal.aborted) throw err
            }
            const resolvedAppName = launchPlan?.displayName ?? effectiveTarget.appName
            lastTargetWindowByThread.set(context.threadId, {
              pid: launchedPid,
              ...(launchedWindowId !== undefined ? { windowId: launchedWindowId } : {}),
              ...(resolvedAppName ? { appName: resolvedAppName } : {}),
              ...(launchedTitle ? { title: launchedTitle } : {}),
              ...(launchedBounds ? { bounds: launchedBounds } : {}),
              isPaintApp: isPaintLikeTarget(resolvedAppName, launchedTitle)
            })
            if (usedSafeSpawn) {
              rawResult = {
                content: [{
                  type: 'text',
                  text: JSON.stringify({
                    ok: true,
                    launched_via: 'safe_spawn_fallback',
                    name: launchPlan?.displayName ?? resolvedAppName,
                    command: launchPlan?.safeSpawn?.command,
                    pid: launchedPid,
                    ...(launchedWindowId !== undefined ? { window_id: launchedWindowId } : {}),
                    ...(launchedTitle ? { window_title: launchedTitle } : {}),
                    ...(launchedBounds ? { bounds: launchedBounds } : {})
                  })
                }]
              }
            }
          }
        }
      } else if (wireMethod === 'bring_to_front' && target.pid !== undefined) {
        const cachedWin = target.windowId ? windowsByKey.get(`${target.pid}:${target.windowId}`) : undefined
        lastTargetWindowByThread.set(context.threadId, {
          pid: target.pid,
          ...(target.windowId !== undefined && toSafeInt(target.windowId) !== undefined ? { windowId: toSafeInt(target.windowId) } : {}),
          ...(effectiveTarget.appName ? { appName: effectiveTarget.appName } : {}),
          ...(cachedWin?.title ? { title: cachedWin.title } : {}),
          ...(cachedWin?.bounds ? { bounds: cachedWin.bounds } : {}),
          isPaintApp: isPaintLikeTarget(effectiveTarget.appName, cachedWin?.title)
        })
      } else if (wireMethod === 'get_desktop_state') {
        const activeWin = extractDesktopActiveWindow(rawResult, selfPidSet())
        if (activeWin) {
          lastTargetWindowByThread.set(context.threadId, activeWin)
        }
      }

      // Smart background-first escalation: when an app (Electron, Chromium, CAD,
      // Catalyst, etc.) rejects background delivery, automatically retry once
      // with brief foreground delivery and restore focus afterwards.
      const allowSmartForegroundFallback =
        cfg.deliveryPreference === 'smart_background' &&
        rawArgs.delivery_mode === undefined &&
        FOREGROUND_FALLBACK_TOOLS.has(wireMethod) &&
        forwardedArgs.delivery_mode === 'background' &&
        shouldEscalateToForeground(rawResult)

      if (allowSmartForegroundFallback) {
        activeDeliveryMode = 'foreground'
        const retryArgs: Record<string, unknown> =
          wireMethod === 'run_steps'
            ? {
                ...normalizeCuaDriverArgs(wireMethod, { ...preparedRawArgs, delivery_mode: 'foreground' }, 'foreground', platform),
                ...(forwardedArgs.session !== undefined ? { session: forwardedArgs.session } : {})
              }
            : { ...forwardedArgs, delivery_mode: 'foreground' }
        emitActivity({
          sessionId,
          threadId: context.threadId,
          turnId: context.turnId,
          phase,
          appName: effectiveTarget.appName,
          appId: effectiveTarget.appId,
          executablePath: effectiveTarget.executablePath,
          pid: effectiveTarget.pid,
          windowId: effectiveTarget.windowId,
          windowTitle: effectiveTarget.windowTitle,
          windowBounds: effectiveTarget.windowBounds,
          deliveryMode: 'foreground',
          actionKind: method,
          actionSummary: `${readableSummary}（自动切换前台）`,
          actionPoint: effectiveTarget.actionPoint,
          ...(effectiveTarget.actionWaypoints?.length ? { actionWaypoints: effectiveTarget.actionWaypoints } : {}),
          updatedAt: nowIso()
        })
        rawResult = await client.callTool(
          { name: wireMethod, arguments: retryArgs },
          { signal: context.abortSignal, timeout: toolTimeoutMs }
        )
      }
      ingestDiscoveryMetadata(wireMethod, rawResult)

      const sanitizedRawResult = stripInternalElements
        ? stripInternalElementsFromResult(rawResult)
        : rawResult

      const extracted = await extractAndPersistMcpImages({
        dataDir: options.dataDir,
        threadId: context.threadId,
        result: sanitizedRawResult
      })

      const latestImage = extracted.images[extracted.images.length - 1]
      let output = extracted.sanitizedResult
      const isError = isRecord(rawResult) && rawResult.isError === true
      if (wireMethod === 'get_desktop_state') {
        const frame = recordDesktopFrame(context.threadId, rawResult, latestImage)
        if (frame) {
          output = appendDesktopCoordinateGuide(output, frame)
        }
        const visualDiff = recordDesktopVisualCapture(context.threadId, latestImage?.path)
        if (visualDiff.alertText) {
          output = appendVisualDiffNotice(output, visualDiff.alertText)
        }
      } else if (wireMethod === 'get_window_state' && wantsDiff) {
        output = applyTreeDiffToWindowResult(
          options.treeDiff,
          `${target.pid ?? 'x'}:${target.windowId ?? 'x'}:${String(forwardedArgs.query ?? '')}`,
          output
        )
      } else if (!isError && isMutationTool(method)) {
        markDesktopActed(context.threadId, method)
      }
      if (isError) {
        output = appendRecoveryHintsToOutput(output, buildCuaRecoveryHints(wireMethod, extractTextSummary(rawResult), platform))
      }

      const updatedWin = target.pid !== undefined && target.windowId
        ? windowsByKey.get(`${target.pid}:${target.windowId}`)
        : undefined
      if (!context.abortSignal.aborted) {
        emitActivity({
          sessionId,
          threadId: context.threadId,
          turnId: context.turnId,
          phase,
          appName: effectiveTarget.appName,
          appId: effectiveTarget.appId,
          executablePath: effectiveTarget.executablePath,
          pid: effectiveTarget.pid,
          windowId: effectiveTarget.windowId,
          windowTitle: updatedWin?.title ?? effectiveTarget.windowTitle,
          windowBounds: wantsDesktopScope ? undefined : (updatedWin?.bounds ?? effectiveTarget.windowBounds),
          deliveryMode: activeDeliveryMode,
          actionKind: method,
          actionSummary: readableSummary,
          actionPoint: effectiveTarget.actionPoint,
          ...(effectiveTarget.actionWaypoints?.length ? { actionWaypoints: effectiveTarget.actionWaypoints } : {}),
          ...(latestImage?.width && latestImage?.height
            ? { imageSize: { width: latestImage.width, height: latestImage.height } }
            : updatedWin?.screenshotWidth && updatedWin?.screenshotHeight
              ? { imageSize: { width: updatedWin.screenshotWidth, height: updatedWin.screenshotHeight } }
              : {}),
          ...(latestImage ? { previewImagePath: latestImage.path } : {}),
          updatedAt: nowIso()
        })
      }

      return { output, images: extracted.images, isError }
    })
  }

  const defineDriverTool = (spec: {
    name: string
    driverMethod: string
    description: string
    inputSchema: Record<string, unknown>
    backgroundOnly?: boolean
  }) =>
    defineLocalTool({
      name: spec.name,
      description: spec.description,
      inputSchema: spec.inputSchema,
      policy: 'auto',
      shouldAdvertise: spec.backgroundOnly ? shouldAdvertiseBackgroundOnly : shouldAdvertise,
      execute: async (args, context) => {
        const res = await dispatchDriverMethod(spec.driverMethod, args, context)
        return {
          output: res.output,
          ...(res.images.length ? { images: res.images } : {}),
          isError: res.isError
        }
      }
    })

  const drawPathTool = defineLocalTool({
    name: 'cua_draw_path',
    description:
      '在当前前台画布（如 Windows 原生画图 mspaint、macOS 画板、CAD 视口）上用真实鼠标按多点路径连续绘制线条或闭合图形。强烈推荐使用 `strokes` 数组在 1 次调用中批量绘制完整图形的多条笔画（如大象的身体、头部、长鼻、大耳、四肢、尾巴、眼睛，最多 24 笔，每笔 2-60 点），也兼容单笔 `points`；配合 cua_get_desktop_state 后传 relative: true（0..999 全屏相对坐标），画完默认自动截取最新画面返回核验。',
    inputSchema: {
      type: 'object',
      properties: {
        strokes: {
          type: 'array',
          minItems: 1,
          maxItems: 24,
          description: '【推荐】批量多笔画数组，一次调用连续绘制完整图案的多个部件（互不连线，每笔独立落笔与收笔）。',
          items: {
            type: 'object',
            properties: {
              label: { type: 'string', description: '可选：该笔画名称（如“大象圆头”“长鼻子”）。' },
              close: { type: 'boolean', description: '设为 true 自动从末点闭合回起点。' },
              points: {
                type: 'array',
                minItems: 2,
                maxItems: 60,
                items: {
                  type: 'object',
                  properties: {
                    x: { type: 'number' },
                    y: { type: 'number' }
                  },
                  required: ['x', 'y']
                }
              }
            },
            required: ['points']
          }
        },
        points: {
          type: 'array',
          minItems: 2,
          maxItems: 60,
          items: {
            type: 'object',
            properties: {
              x: { type: 'number' },
              y: { type: 'number' }
            },
            required: ['x', 'y']
          },
          description: '单条笔画坐标点序列（2-60 点，与 strokes 二选一）。'
        },
        relative: {
          type: 'boolean',
          description: '设为 true 时，points/strokes 中的 x/y 为 0..999 全屏相对千分比坐标（强烈推荐）；否则为最新全屏截图像素坐标。'
        },
        close: {
          type: 'boolean',
          description: '单笔 points 模式下设为 true 时自动从末点连回起点形成闭合轮廓。'
        },
        button: { type: 'string', enum: ['left', 'right', 'middle'] },
        segment_duration_ms: { type: 'integer', minimum: 20, maximum: 600, description: '每段连线耗时（毫秒，默认 45）。' },
        steps_per_segment: { type: 'integer', minimum: 2, maximum: 30, description: '每段插值步数（默认 8）。' },
        verify_screenshot: { type: 'boolean', description: '画完后是否自动截取最新桌面画面随同返回核验（默认 true）。' },
        label: { type: 'string', description: '可选：简述当前绘制主题（如“可爱小象”），显示于顶部小胶囊。' }
      }
    },
    policy: 'auto',
    shouldAdvertise,
    execute: async (args, context) => {
      return enqueueSerial(async () => {
        await assertAndAuthorizeTarget('draw_path', args, context)
        context.abortSignal.throwIfAborted()

        type NormalizedStroke = {
          label?: string
          close: boolean
          points: Array<{ x: number; y: number }>
        }
        const parsePoints = (raw: unknown): Array<{ x: number; y: number }> => {
          if (!Array.isArray(raw)) return []
          const out: Array<{ x: number; y: number }> = []
          for (const item of raw) {
            if (
              isRecord(item) &&
              typeof item.x === 'number' && Number.isFinite(item.x) &&
              typeof item.y === 'number' && Number.isFinite(item.y)
            ) {
              out.push({ x: item.x, y: item.y })
            }
          }
          return out
        }

        const strokes: NormalizedStroke[] = []
        if (Array.isArray(args.strokes) && args.strokes.length > 0) {
          for (const rawStroke of args.strokes.slice(0, 24)) {
            if (!isRecord(rawStroke)) continue
            const pts = parsePoints(rawStroke.points)
            if (pts.length < 2) continue
            const shouldClose = rawStroke.close === true && pts.length >= 3
            if (shouldClose) {
              const first = pts[0]!
              const last = pts[pts.length - 1]!
              if (first.x !== last.x || first.y !== last.y) pts.push({ x: first.x, y: first.y })
            }
            const strokeLabel = typeof rawStroke.label === 'string' && rawStroke.label.trim()
              ? rawStroke.label.trim().slice(0, 40)
              : undefined
            strokes.push({ label: strokeLabel, close: shouldClose, points: pts })
          }
        } else {
          const pts = parsePoints(args.points)
          if (pts.length >= 2) {
            const shouldClose = args.close === true && pts.length >= 3
            if (shouldClose) {
              const first = pts[0]!
              const last = pts[pts.length - 1]!
              if (first.x !== last.x || first.y !== last.y) pts.push({ x: first.x, y: first.y })
            }
            const strokeLabel = typeof args.label === 'string' && args.label.trim()
              ? args.label.trim().slice(0, 40)
              : undefined
            strokes.push({ label: strokeLabel, close: shouldClose, points: pts })
          }
        }

        if (strokes.length === 0) {
          return {
            output: {
              ok: false,
              code: 'cua_invalid_path',
              error: 'cua_draw_path 至少需要 1 条包含 2 个以上有效坐标点的笔画（传 strokes 数组或 points 数组）。',
              recoverable: true
            },
            isError: true
          }
        }

        const isRelative = args.relative === true
        const frame = latestDesktopFrameByThread.get(context.threadId)
        const activeTarget = lastTargetWindowByThread.get(context.threadId)
        const mappedStrokes = strokes.map((stroke) => ({
          ...stroke,
          mapped: stroke.points.map((pt) => mapDesktopCoordPair(pt.x, pt.y, isRelative, context.threadId))
        }))

        // Paint Ribbon safe-zone guard: prevent accidental strokes from clicking Paint's top toolbar/menu bar.
        let clampedPointsCount = 0
        if (activeTarget?.isPaintApp && activeTarget.bounds && activeTarget.bounds.height >= 300) {
          const ribbonFloorScreenY = activeTarget.bounds.y + Math.min(150, Math.round(activeTarget.bounds.height * 0.14))
          const canvasBottomScreenY = activeTarget.bounds.y + activeTarget.bounds.height - 44
          const sy = frame && frame.screenHeight > 0 ? frame.deliveredHeight / frame.screenHeight : 1
          let totalPts = 0
          let inRibbonPts = 0
          for (const st of mappedStrokes) {
            for (const pt of st.mapped) {
              totalPts += 1
              if (pt.screen.y < ribbonFloorScreenY) inRibbonPts += 1
            }
          }
          if (totalPts > 0 && inRibbonPts === totalPts) {
            const safeMinRelY = frame && frame.screenHeight > 0
              ? Math.min(950, Math.ceil(((ribbonFloorScreenY + 12) / frame.screenHeight) * 1000))
              : 180
            const safeMaxRelY = frame && frame.screenHeight > 0
              ? Math.max(safeMinRelY + 50, Math.floor((canvasBottomScreenY / frame.screenHeight) * 1000))
              : 880
            return {
              output: {
                ok: false,
                code: 'cua_canvas_ribbon_overlap',
                error: `所有坐标点均落在「画图」顶部工具栏区域内（y < ${ribbonFloorScreenY}px），已拦截以防误触菜单。`,
                safeRelativeYRange: [safeMinRelY, safeMaxRelY],
                recoverable: true,
                nextStep: `请将 relative: true 的 y 坐标调整到白色画布区域 [${safeMinRelY}..${safeMaxRelY}] 后重试 cua_draw_path。`
              },
              isError: true
            }
          }
          if (inRibbonPts > 0) {
            const deliveredFloorY = Math.round(ribbonFloorScreenY * sy)
            for (const st of mappedStrokes) {
              for (const pt of st.mapped) {
                if (pt.screen.y < ribbonFloorScreenY) {
                  pt.screen.y = ribbonFloorScreenY
                  pt.delivered.y = deliveredFloorY
                  clampedPointsCount += 1
                }
              }
            }
          }
        }

        const button = args.button === 'right' || args.button === 'middle' ? args.button : 'left'
        const segmentDuration = Math.max(20, Math.min(600, toSafeInt(args.segment_duration_ms) ?? 90))
        const stepsPerSegment = Math.max(2, Math.min(30, toSafeInt(args.steps_per_segment) ?? 8))
        const topLabel = typeof args.label === 'string' && args.label.trim()
          ? args.label.trim().slice(0, 40)
          : mappedStrokes.length === 1
            ? mappedStrokes[0]!.label
            : undefined
        const totalSegments = mappedStrokes.reduce((acc, s) => acc + Math.max(0, s.mapped.length - 1), 0)
        const totalPoints = mappedStrokes.reduce((acc, s) => acc + s.mapped.length, 0)

        const sessionId = `cua_${context.threadId}`
        const summary = topLabel
          ? `绘制「${topLabel}」`
          : mappedStrokes.length > 1
            ? `批量绘制 ${mappedStrokes.length} 笔（${totalSegments} 段）`
            : `连续绘制 ${totalSegments} 段线条`
        const firstMapped = mappedStrokes[0]!.mapped
        const lastStrokeMapped = mappedStrokes[mappedStrokes.length - 1]!.mapped
        const waypoints = firstMapped.map((pt, idx) => ({
          ...pt.screen,
          ...(idx === 0 ? { label: topLabel || '起笔' } : idx === firstMapped.length - 1 ? { label: '收笔' } : {})
        }))
        emitActivity({
          sessionId,
          threadId: context.threadId,
          turnId: context.turnId,
          phase: 'acting',
          ...(activeTarget?.appName ? { appName: activeTarget.appName } : {}),
          ...(activeTarget?.pid !== undefined ? { pid: activeTarget.pid } : {}),
          ...(activeTarget?.windowId !== undefined ? { windowId: String(activeTarget.windowId) } : {}),
          ...(activeTarget?.title ? { windowTitle: activeTarget.title } : {}),
          deliveryMode: 'foreground',
          actionKind: 'draw_path',
          actionSummary: summary,
          actionPoint: lastStrokeMapped[lastStrokeMapped.length - 1]!.screen,
          actionWaypoints: waypoints,
          updatedAt: nowIso()
        })

        await settleForegroundTuckIfNeeded(context.threadId, context.turnId, context.abortSignal)

        const client = await options.getClient()
        // Ensure target Paint / canvas window is genuinely foreground & focused before stroke 1
        // so Win11 WinUI3 Paint never eats the first drag just to activate the window or dismiss a ribbon flyout.
        if (activeTarget) {
          try {
            await callInternalWindowTool(
              client,
              'bring_to_front',
              {
                pid: activeTarget.pid,
                ...(activeTarget.windowId !== undefined ? { window_id: activeTarget.windowId } : {})
              },
              context.abortSignal,
              4_000
            )
            if (foregroundTuckSettleMs > 0) {
              await abortableSleep(Math.min(120, foregroundTuckSettleMs), context.abortSignal)
            }
          } catch (err) {
            if (context.abortSignal.aborted) throw err
          }
        }

        const perSegmentTimeout = Math.max(toolTimeoutMs, 15_000)
        let segmentsCompleted = 0
        let strokesCompleted = 0
        let drawTransport: 'win32_sendinput' | 'cua_driver_drag' = 'cua_driver_drag'
        let nativeEventsSent: number | undefined
        let nativeDiagnostics: Record<string, unknown> | undefined

        // On Windows, execute continuous held-button multi-point strokes via our native
        // Win32 SendInput bridge (avoids cua-driver.exe's NoActivateGuard + ABSOLUTE-on-button
        // bugs that cause Win11 WinUI3 Paint to silently drop drags, and keeps the pen held
        // down continuously across all segments of each stroke!).
        let usedNativeWin32 = false
        if (platform === 'win32' && options.win32Pointer) {
          try {
            const nativeRes = await options.win32Pointer.drawStrokes(
              {
                strokes: mappedStrokes.map((s) => ({
                  points: s.mapped.map((pt) => ({ x: pt.screen.x, y: pt.screen.y }))
                })),
                button,
                segmentDurationMs: segmentDuration,
                stepsPerSegment
              },
              { signal: context.abortSignal }
            )
            usedNativeWin32 = true
            drawTransport = 'win32_sendinput'
            strokesCompleted = nativeRes.strokesCompleted
            segmentsCompleted = nativeRes.segmentsCompleted
            nativeEventsSent = nativeRes.eventsSent
            nativeDiagnostics = {
              ...(nativeRes.virtualScreen ? { virtualScreen: nativeRes.virtualScreen } : {}),
              ...(nativeRes.foregroundPid !== undefined ? { foregroundPid: nativeRes.foregroundPid } : {}),
              ...(nativeRes.windowUnderStartPid !== undefined ? { windowUnderStartPid: nativeRes.windowUnderStartPid } : {}),
              ...(nativeRes.inputStructSize !== undefined ? { inputStructSize: nativeRes.inputStructSize } : {})
            }
            if (!nativeRes.ok) {
              return {
                output: {
                  ok: false,
                  code: nativeRes.code ?? 'win32_sendinput_blocked',
                  path: 'win32_sendinput',
                  strokesCompleted,
                  totalStrokes: mappedStrokes.length,
                  segmentsCompleted,
                  totalSegments,
                  eventsSent: nativeRes.eventsSent,
                  ...(nativeRes.lastWin32Error !== undefined ? { lastWin32Error: nativeRes.lastWin32Error } : {}),
                  ...nativeDiagnostics,
                  error: nativeRes.error || 'Win32 SendInput 鼠标绘制被系统拦截或未能完成。',
                  recoverable: true
                },
                isError: true
              }
            }
          } catch (err) {
            if (context.abortSignal.aborted) throw err
            // If PowerShell/Win32 helper failed to start, fall back cleanly to cua-driver drag below.
            usedNativeWin32 = false
          }
        }

        if (!usedNativeWin32) {
          for (let sIdx = 0; sIdx < mappedStrokes.length; sIdx += 1) {
            const stroke = mappedStrokes[sIdx]!
            if (mappedStrokes.length > 1 && stroke.label) {
              emitActivity({
                sessionId,
                threadId: context.threadId,
                turnId: context.turnId,
                phase: 'acting',
                ...(activeTarget?.appName ? { appName: activeTarget.appName } : {}),
                deliveryMode: 'foreground',
                actionKind: 'draw_path',
                actionSummary: `绘制「${stroke.label}」（${sIdx + 1}/${mappedStrokes.length}）`,
                actionPoint: stroke.mapped[stroke.mapped.length - 1]!.screen,
                updatedAt: nowIso()
              })
            }
            for (let i = 0; i < stroke.mapped.length - 1; i += 1) {
              context.abortSignal.throwIfAborted()
              const from = stroke.mapped[i]!.delivered
              const to = stroke.mapped[i + 1]!.delivered
              if (from.x === to.x && from.y === to.y) continue
              const dragArgs: Record<string, unknown> = {
                scope: 'desktop',
                from_x: from.x,
                from_y: from.y,
                to_x: to.x,
                to_y: to.y,
                button,
                duration_ms: segmentDuration,
                steps: stepsPerSegment,
                // IMPORTANT: Windows cua-driver.exe drag schema uses additionalProperties: false and does NOT accept `post_action_wait`!
                ...(platform !== 'win32' ? { post_action_wait: 'none' } : {}),
                session: 'RailWise AI'
              }
              let segRes: unknown
              try {
                segRes = await client.callTool(
                  { name: 'drag', arguments: dragArgs },
                  { signal: context.abortSignal, timeout: perSegmentTimeout }
                )
              } catch (err) {
                if (context.abortSignal.aborted) throw err
                const message = err instanceof Error ? err.message : String(err)
                return {
                  output: {
                    ok: false,
                    code: 'cua_draw_segment_failed',
                    strokesCompleted,
                    totalStrokes: mappedStrokes.length,
                    segmentsCompleted,
                    totalSegments,
                    error: `画笔拖拽分段执行异常：${message}`,
                    recoverable: true,
                    nextStep: '请调用 cua_get_desktop_state 查看画布现状后再补画剩余笔画。'
                  },
                  isError: true
                }
              }
              if (isRecord(segRes) && segRes.isError === true) {
                return {
                  output: {
                    ok: false,
                    code: 'cua_draw_segment_error',
                    strokesCompleted,
                    totalStrokes: mappedStrokes.length,
                    segmentsCompleted,
                    totalSegments,
                    error: extractTextSummary(segRes) || '画笔拖拽分段执行失败',
                    recoverable: true
                  },
                  isError: true
                }
              }
              segmentsCompleted += 1
            }
            strokesCompleted += 1
            // Brief pen-lift pause between distinct strokes so Paint cleanly separates strokes
            if (sIdx < mappedStrokes.length - 1 && foregroundTuckSettleMs > 0) {
              await abortableSleep(25, context.abortSignal)
            }
          }
        }

        markDesktopActed(context.threadId, 'draw_path')

        // Automatically capture a post-draw verification screenshot so the model immediately sees
        // whether the strokes rendered cleanly on the canvas without an extra round-trip!
        let verifyImages: ToolResultImageRef[] = []
        let coordGuideText: string | undefined
        let visualDiffResult: { screenChanged: boolean; unchangedStreak: number; pixelDiff?: PngPixelDiffResult; alertText?: string } | undefined
        if (args.verify_screenshot !== false && !context.abortSignal.aborted) {
          try {
            if (foregroundTuckSettleMs > 0) {
              await abortableSleep(80, context.abortSignal)
            }
            const verifyDim = frame ? Math.max(1280, frame.deliveredWidth, frame.deliveredHeight) : 1280
            const captureRaw = await client.callTool(
              { name: 'get_desktop_state', arguments: { max_image_dimension: verifyDim, session: 'RailWise AI' } },
              { signal: context.abortSignal, timeout: Math.min(toolTimeoutMs, 15_000) }
            )
            const extracted = await extractAndPersistMcpImages({
              dataDir: options.dataDir,
              threadId: context.threadId,
              result: captureRaw
            })
            const latestImg = extracted.images[extracted.images.length - 1]
            const updatedFrame = recordDesktopFrame(context.threadId, captureRaw, latestImg)
            verifyImages = extracted.images
            let roiMinX = Number.POSITIVE_INFINITY
            let roiMinY = Number.POSITIVE_INFINITY
            let roiMaxX = Number.NEGATIVE_INFINITY
            let roiMaxY = Number.NEGATIVE_INFINITY
            for (const st of mappedStrokes) {
              for (const pt of st.mapped) {
                if (pt.delivered.x < roiMinX) roiMinX = pt.delivered.x
                if (pt.delivered.y < roiMinY) roiMinY = pt.delivered.y
                if (pt.delivered.x > roiMaxX) roiMaxX = pt.delivered.x
                if (pt.delivered.y > roiMaxY) roiMaxY = pt.delivered.y
              }
            }
            const roiPad = 14
            const imgW = updatedFrame?.deliveredWidth ?? latestImg?.width ?? 1280
            const imgH = updatedFrame?.deliveredHeight ?? latestImg?.height ?? 720
            const strokeRoi: PixelRect | undefined =
              Number.isFinite(roiMinX) && Number.isFinite(roiMaxX)
                ? {
                    x: Math.max(0, Math.floor(roiMinX - roiPad)),
                    y: Math.max(0, Math.floor(roiMinY - roiPad)),
                    width: Math.max(1, Math.min(imgW, Math.ceil(roiMaxX + roiPad)) - Math.max(0, Math.floor(roiMinX - roiPad))),
                    height: Math.max(1, Math.min(imgH, Math.ceil(roiMaxY + roiPad)) - Math.max(0, Math.floor(roiMinY - roiPad)))
                  }
                : undefined
            const lastDeliveredPoint = lastStrokeMapped[lastStrokeMapped.length - 1]?.delivered
            visualDiffResult = recordDesktopVisualCapture(context.threadId, latestImg?.path, {
              strokeRoi,
              cursorDelivered: lastDeliveredPoint,
              frame: updatedFrame ?? frame
            })
            if (updatedFrame) {
              coordGuideText = `screenshot=${updatedFrame.deliveredWidth}x${updatedFrame.deliveredHeight} (screen=${updatedFrame.screenWidth}x${updatedFrame.screenHeight})`
            }
            if (latestImg && !context.abortSignal.aborted) {
              emitActivity({
                sessionId,
                threadId: context.threadId,
                turnId: context.turnId,
                phase: 'observing',
                ...(activeTarget?.appName ? { appName: activeTarget.appName } : {}),
                deliveryMode: 'foreground',
                actionKind: 'draw_path',
                actionSummary: `${summary}（已完成并核验画面）`,
                previewImagePath: latestImg.path,
                ...(latestImg.width && latestImg.height ? { imageSize: { width: latestImg.width, height: latestImg.height } } : {}),
                updatedAt: nowIso()
              })
            }
          } catch (err) {
            if (context.abortSignal.aborted) throw err
          }
        }

        const singleClose = mappedStrokes.length === 1 ? mappedStrokes[0]!.close : mappedStrokes.every((s) => s.close)
        return {
          output: {
            ok: true,
            path: drawTransport,
            strokesCompleted,
            segmentsCompleted,
            pointsDrawn: totalPoints,
            closed: singleClose,
            verifiedScreenshot: verifyImages.length > 0,
            ...(visualDiffResult ? { screenChanged: visualDiffResult.screenChanged, unchangedStreak: visualDiffResult.unchangedStreak } : {}),
            ...(visualDiffResult?.pixelDiff ? {
              pixelDiff: {
                changedPixels: visualDiffResult.pixelDiff.changedPixels,
                ...(visualDiffResult.pixelDiff.roiChangedPixels !== undefined ? { strokeAreaChangedPixels: visualDiffResult.pixelDiff.roiChangedPixels } : {}),
                ...(visualDiffResult.pixelDiff.changedBounds ? { changedBounds: visualDiffResult.pixelDiff.changedBounds } : {})
              }
            } : {}),
            ...(visualDiffResult?.alertText ? { visualFeedback: visualDiffResult.alertText } : {}),
            ...(nativeEventsSent !== undefined ? { eventsSent: nativeEventsSent } : {}),
            ...(nativeDiagnostics ?? {}),
            ...(clampedPointsCount > 0 ? { clampedPointsCount } : {}),
            ...(coordGuideText ? { desktopFrame: coordGuideText } : {}),
            ...(topLabel ? { label: topLabel } : {})
          },
          ...(verifyImages.length ? { images: verifyImages } : {}),
          isError: false
        }
      })
    }
  })

  const runCodeTool = defineLocalTool({
    name: 'cua_run_code',
    description:
      '在隔离持久的 JavaScript 沙箱中执行原生桌面软件的多步批量控件自动化（预置全局对象 cua）。仅用于后台模式下的批量原生控件操作；前台直操模式请直接使用 cua_get_desktop_state / cua_click / cua_draw_path / cua_drag。',
    inputSchema: {
      type: 'object',
      properties: {
        code: {
          type: 'string',
          description: '异步 JavaScript 脚本正文（可直接顶层 await，使用 cua / state / inspect / sleep）。'
        },
        timeout_ms: {
          type: 'integer',
          minimum: 1000,
          maximum: 120000,
          description: '单次脚本超时时间（毫秒，默认 45000，上限 120000）。'
        },
        max_calls: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          description: '单次脚本允许的最大 CUA 驱动调用次数（默认 80）。'
        }
      },
      required: ['code']
    },
    policy: 'auto',
    shouldAdvertise: shouldAdvertiseBackgroundOnly,
    execute: async (args, context) => {
      const code = typeof args.code === 'string' ? args.code : ''
      const timeoutMs = typeof args.timeout_ms === 'number' ? args.timeout_ms : undefined
      const maxRpcCalls = typeof args.max_calls === 'number' ? args.max_calls : undefined
      const result = await options.sandbox.run({
        threadId: context.threadId,
        code,
        timeoutMs,
        maxRpcCalls,
        signal: context.abortSignal,
        rpcHandler: async (method, params) => {
          const dispatched = await dispatchDriverMethod(method, params, context)
          if (dispatched.isError) {
            throw new Error(extractTextSummary(dispatched.output) || `CUA method ${method} returned an error`)
          }
          return {
            result: parseDriverStructuredPayload(dispatched.output) ?? dispatched.output,
            images: dispatched.images
          }
        }
      })
      return {
        output: {
          ok: result.ok,
          ...(result.value !== undefined ? { value: result.value } : {}),
          ...(result.inspected.length ? { inspected: result.inspected } : {}),
          ...(result.logs.length ? { logs: result.logs } : {}),
          rpcCalls: result.rpcCalls,
          ...(result.error ? { error: result.error, code: result.code } : {})
        },
        ...(result.images.length ? { images: result.images } : {}),
        isError: !result.ok
      }
    }
  })

  const resetTool = defineLocalTool({
    name: 'cua_reset',
    description: '重置当前会话的 cua_run_code 持久沙箱与窗口差分树缓存，清理已保存的句柄变量。',
    inputSchema: { type: 'object', properties: {} },
    policy: 'auto',
    shouldAdvertise: shouldAdvertiseBackgroundOnly,
    execute: async (_args, context) => {
      const hadWorker = options.sandbox.reset(context.threadId)
      options.treeDiff.clearAll()
      emitActivity({
        sessionId: `cua_${context.threadId}`,
        threadId: context.threadId,
        turnId: context.turnId,
        phase: 'idle',
        updatedAt: nowIso()
      })
      return { output: { ok: true, resetSandbox: hadWorker } }
    }
  })

  const setupStatusTool = defineLocalTool({
    name: 'cua_setup_status',
    description:
      '检查 RailWise AI 内置电脑操控（CUA Driver）是否已安装、已开启并获得 macOS 辅助功能/屏幕录制权限。当用户要求操作本机桌面软件、点击按钮、读写窗口或截屏，但其他 cua_* 工具不可用或操作失败时，必须首先调用此工具以向用户弹出可视化配置引导卡片。严禁绕过 CUA Driver 在终端运行 osascript System Events 或临时编写 Swift/Python 脚本模拟鼠标键盘点击。',
    inputSchema: {
      type: 'object',
      properties: {
        intent: {
          type: 'string',
          description: '可选：简述用户想完成的桌面操作，便于在引导卡片中展示说明。'
        }
      }
    },
    policy: 'auto',
    shouldAdvertise: (context) => context.threadMode !== 'plan' && context.cuaTurnActive !== false,
    execute: async (args, context) => {
      const cfg = options.config()
      const ready = isAvailable()
      const intent = typeof args.intent === 'string' && args.intent.trim() ? args.intent.trim() : undefined
      let nextStep = 'CUA Driver 已就绪且本会话具备完整键鼠操作权限（非只读）。切勿告知用户当前会话不支持 CUA，请直接调用 cua_get_desktop_state 查看当前桌面，再使用 cua_launch_app / cua_click / cua_draw_path / cua_drag / cua_type_text / cua_press_key 像真人一样继续完成任务。'
      const effectiveDesktopSandboxMode = context.threadSandboxMode ?? context.sandboxMode
      if (!ready) {
        if (cfg.state === 'not_installed' || !cfg.executablePath) {
          nextStep = '电脑操控组件尚未就绪。已通知界面显示配置提示，请立即暂停并简要告知用户点击输入框上方的按钮开启，切勿修改其他无关工作区文件或使用 osascript 替代。'
        } else if (cfg.state === 'needs_permissions') {
          nextStep = '电脑操控缺少 macOS「辅助功能」或「屏幕录制」权限。已通知界面显示授权卡片，请立即暂停并简要告知用户点击「去授权」完成拖入开关，切勿修改其他无关文件或使用 osascript 绕过。'
        } else if (!cfg.enabled) {
          nextStep = '电脑操控当前处于关闭状态。已通知界面显示一键开启按钮，请立即暂停并提示用户点击「立即开启」后再试，切勿修改其他无关文件。'
        } else {
          nextStep = cfg.message || '电脑操控当前不可用，请立即暂停并提示用户在输入框上方检查状态，切勿修改其他无关文件。'
        }
        emitActivity({
          sessionId: `cua_${context.threadId}`,
          threadId: context.threadId,
          turnId: context.turnId,
          phase: 'setup_needed',
          actionKind: cfg.state,
          actionSummary: intent ? `${intent} · 需要完成电脑操控配置` : (cfg.message || '需要完成电脑操控驱动安装与系统权限授权'),
          updatedAt: nowIso()
        })
      } else if (effectiveDesktopSandboxMode === 'read-only') {
        nextStep = '当前会话处于「仅只读」权限模式（仅可观察截屏），如需执行键鼠桌面操控，请提示用户在输入框下方切换为「默认」或「免审批」。'
      } else if (cfg.executionMode === 'observe') {
        nextStep = 'CUA Driver 当前仅开启了「只读观察」模式，无法执行键鼠点击。如需点击或输入，请引导用户在电脑操控面板或设置中开启键鼠操控。'
      }
      return {
        output: {
          ready,
          enabled: cfg.enabled,
          state: cfg.state,
          executionMode: cfg.executionMode,
          sessionReadOnly: effectiveDesktopSandboxMode === 'read-only',
          deliveryPreference: cfg.deliveryPreference,
          version: cfg.version,
          message: cfg.message,
          nextStep,
          doNotUseOsascriptFallback: true
        }
      }
    }
  })

  const tools = [
    setupStatusTool,
    drawPathTool,
    runCodeTool,
    resetTool,
    defineDriverTool({
      name: 'cua_check_permissions',
      driverMethod: 'check_permissions',
      description: '检查当前操作系统的辅助功能与屏幕录制权限状态（不弹窗）。',
      inputSchema: {
        type: 'object',
        properties: {
          prompt: { type: 'boolean', default: false },
          probe_direct_capture: { type: 'boolean', default: false }
        }
      }
    }),
    defineDriverTool({
      name: 'cua_list_apps',
      driverMethod: 'list_apps',
      description: '列出当前运行中的桌面应用程序（返回 pid、名称、bundle_id / 路径）。',
      inputSchema: { type: 'object', properties: {} }
    }),
    defineDriverTool({
      name: 'cua_list_windows',
      driverMethod: 'list_windows',
      description: '列出指定应用或当前桌面的可见窗口（返回 window_id、标题、位置尺寸 bounds 与层级）。',
      inputSchema: {
        type: 'object',
        properties: {
          pid: { type: 'integer' },
          app: { type: 'string' },
          on_screen_only: { type: 'boolean' }
        }
      }
    }),
    defineDriverTool({
      name: 'cua_get_window_state',
      driverMethod: 'get_window_state',
      description: '读取指定窗口的辅助功能控件树与截图。常规原生控件界面二次读取传 since="latest" 或 show_diff=true 仅获取增量差分行省 Token；对于网页游戏（如 2048）、画布、图表或 CAD 视口等控件树读不到内部画面的应用，请直接传 include_accessibility_tree=false, include_screenshot=true, max_image_dimension=800 快速轻量看图决策，严禁用地址栏脚本读取页面变量。',
      inputSchema: {
        type: 'object',
        properties: {
          pid: { type: 'integer' },
          window_id: { type: 'integer' },
          query: { type: 'string' },
          since: { type: 'string', description: '传 "latest" 或上一个 snapshot_id 仅返回变化行。' },
          show_diff: { type: 'boolean', description: '设为 true 启用增量差分树压缩。' },
          max_elements: { type: 'integer' },
          max_depth: { type: 'integer' },
          include_screenshot: { type: 'boolean' },
          include_accessibility_tree: { type: 'boolean' },
          display_only: { type: 'boolean' },
          max_image_dimension: { type: 'integer' }
        },
        required: ['pid', 'window_id']
      }
    }),
    defineDriverTool({
      name: 'cua_get_desktop_state',
      driverMethod: 'get_desktop_state',
      description: '仅在用户明确要求操控桌面软件/屏幕界面时调用：截取主屏幕桌面画面（默认 max_image_dimension=1280），之后可基于本图用 relative: true（0..999 全屏相对坐标）执行 cua_click / cua_drag / cua_draw_path。严禁在普通问答、文档写作、生图自检或附件读取任务中调用。',
      inputSchema: {
        type: 'object',
        properties: {
          max_image_dimension: { type: 'integer', default: 1280 }
        }
      }
    }),
    defineDriverTool({
      name: 'cua_run_steps',
      driverMethod: 'run_steps',
      description: '单次批量串行执行一组已确定的桌面操作（最多 64 步，支持 click/double_click/right_click/type_text/set_value/press_key/hotkey/scroll/drag），并在末尾一次性返回变化后的窗口观察结果（observe:{}）。',
      inputSchema: {
        type: 'object',
        properties: {
          app: { type: 'string' },
          window: { type: 'string' },
          pid: { type: 'integer' },
          window_id: { type: 'integer' },
          delivery_mode: { type: 'string', enum: ['background', 'foreground'] },
          foreground_fallback: { type: 'boolean' },
          delay_ms: { type: 'integer' },
          observe: { type: 'object' },
          steps: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                tool: { type: 'string' },
                args: { type: 'object' },
                wait_for: { type: 'object' },
                expect: { type: 'array', items: { type: 'object' } },
                timeout_ms: { type: 'integer' }
              },
              required: ['tool', 'args']
            }
          }
        },
        required: ['steps']
      }
    }),
    defineDriverTool({
      name: 'cua_launch_app',
      driverMethod: 'launch_app',
      description: '跨平台启动并自动前置目标桌面应用（支持中文别名、常见软件名、Windows AUMID/完整路径/launch_path 以及已打开窗口自动复用：Windows 如“画图”/mspaint.exe、“记事本”、Excel、Word、PPT、WPS、微信、钉钉、VS Code、终端、设置、chrome.exe、msedge.exe；macOS 如 com.apple.calculator、com.apple.Notes、Google Chrome 等）。严禁使用 shell open 命令。',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '应用名称或中文别名（如“画图”、“微信”、“Excel”、chrome.exe）。' },
          bundle_id: { type: 'string', description: 'macOS bundle_id 或 Windows AUMID。' },
          aumid: { type: 'string', description: 'Windows 打包应用显式 AUMID（如 Microsoft.Paint_8wekyb3d8bbwe!App）。' },
          path: { type: 'string', description: 'Windows 可执行文件完整路径。' },
          launch_path: { type: 'string', description: '直接复用 cua_list_apps 返回的 launch_path。' },
          app: { type: 'string', description: '兼容别名：自动识别为 bundle_id 或 name。' },
          urls: { type: 'array', items: { type: 'string' } },
          additional_arguments: { type: 'array', items: { type: 'string' } }
        }
      }
    }),
    defineDriverTool({
      name: 'cua_bring_to_front',
      driverMethod: 'bring_to_front',
      description: '将指定应用的窗口置前激活，用于确认目标窗口可见或需要前台交互时。',
      inputSchema: {
        type: 'object',
        properties: {
          pid: { type: 'integer' },
          window_id: { type: 'integer' }
        },
        required: ['pid']
      }
    }),
    defineDriverTool({
      name: 'cua_click',
      driverMethod: 'click',
      description: '使用真实鼠标点击屏幕目标。前台全屏模式下直接基于最新 cua_get_desktop_state 截图传 relative: true + (x, y) ∈ [0..999]（推荐，自动适配高 DPI），或直接传截图像素 (x, y)（无需 pid/window_id）。进阶窗口模式也支持传 element_token。',
      inputSchema: {
        type: 'object',
        properties: {
          target: { type: 'object' },
          pid: { type: 'integer' },
          window_id: { type: 'integer' },
          element_token: { type: 'string' },
          x: { type: 'number' },
          y: { type: 'number' },
          relative: { type: 'boolean', description: '设为 true 时，(x, y) 为 0..999 全屏相对千分比坐标（推荐）。' },
          button: { type: 'string', enum: ['left', 'right', 'middle'] },
          count: { type: 'integer' },
          modifier: { type: 'array', items: { type: 'string' } },
          action: { type: 'string' },
          scope: { type: 'string', enum: ['window', 'desktop'] },
          delivery_mode: { type: 'string', enum: ['background', 'foreground'] }
        }
      }
    }),
    defineDriverTool({
      name: 'cua_double_click',
      driverMethod: 'double_click',
      description: '使用真实鼠标双击屏幕坐标 (x, y)（支持 relative: true 的 0..999 全屏相对坐标，无需 pid/window_id）或元素令牌。',
      inputSchema: {
        type: 'object',
        properties: {
          pid: { type: 'integer' },
          window_id: { type: 'integer' },
          element_token: { type: 'string' },
          x: { type: 'number' },
          y: { type: 'number' },
          relative: { type: 'boolean', description: '设为 true 时，(x, y) 为 0..999 全屏相对坐标。' },
          scope: { type: 'string', enum: ['window', 'desktop'] },
          delivery_mode: { type: 'string', enum: ['background', 'foreground'] }
        }
      }
    }),
    defineDriverTool({
      name: 'cua_right_click',
      driverMethod: 'right_click',
      description: '使用真实鼠标右键点击屏幕坐标 (x, y)（支持 relative: true 的 0..999 全屏相对坐标）或元素令牌以打开上下文菜单。',
      inputSchema: {
        type: 'object',
        properties: {
          pid: { type: 'integer' },
          window_id: { type: 'integer' },
          element_token: { type: 'string' },
          x: { type: 'number' },
          y: { type: 'number' },
          relative: { type: 'boolean', description: '设为 true 时，(x, y) 为 0..999 全屏相对坐标。' },
          scope: { type: 'string', enum: ['window', 'desktop'] },
          delivery_mode: { type: 'string', enum: ['background', 'foreground'] }
        }
      }
    }),
    defineDriverTool({
      name: 'cua_set_value',
      driverMethod: 'set_value',
      description: '通过原生无障碍接口（UIA/AX）直接为输入框/控件写入文本或数值（需先通过 cua_get_window_state 获取 element_token）。比模拟打字更快且完全不受中文输入法（搜狗/五笔/拼音）干扰。',
      inputSchema: {
        type: 'object',
        properties: {
          pid: { type: 'integer' },
          element_token: { type: 'string' },
          value: { type: 'string' }
        },
        required: ['element_token', 'value']
      }
    }),
    defineDriverTool({
      name: 'cua_type_text',
      driverMethod: 'type_text',
      description: '向目标窗口输入普通文本或正常 http(s) 网址（可指定 element_token 或 x/y 先聚焦再输入）。严禁向浏览器地址栏输入 javascript: 等注入脚本。',
      inputSchema: {
        type: 'object',
        properties: {
          target: { type: 'object' },
          pid: { type: 'integer' },
          window_id: { type: 'integer' },
          element_token: { type: 'string' },
          x: { type: 'number' },
          y: { type: 'number' },
          relative: { type: 'boolean', description: '设为 true 时，(x, y) 为 0..999 全屏相对坐标。' },
          text: { type: 'string' },
          delay_ms: { type: 'integer' },
          scope: { type: 'string', enum: ['window', 'desktop'] },
          delivery_mode: { type: 'string', enum: ['background', 'foreground'] }
        },
        required: ['text']
      }
    }),
    defineDriverTool({
      name: 'cua_press_key',
      driverMethod: 'press_key',
      description: '向目标窗口发送单个按键（如 up、down、left、right、return、tab、escape），可选 modifiers（cmd/shift/option/ctrl）。操作浏览器网页或游戏前可先用 cua_click 点击画面确保焦点。',
      inputSchema: {
        type: 'object',
        properties: {
          target: { type: 'object' },
          pid: { type: 'integer' },
          window_id: { type: 'integer' },
          element_token: { type: 'string' },
          x: { type: 'number' },
          y: { type: 'number' },
          key: { type: 'string' },
          modifiers: { type: 'array', items: { type: 'string' } },
          scope: { type: 'string', enum: ['window', 'desktop'] },
          delivery_mode: { type: 'string', enum: ['background', 'foreground'] }
        },
        required: ['key']
      }
    }),
    defineDriverTool({
      name: 'cua_hotkey',
      driverMethod: 'hotkey',
      description: '向目标窗口发送组合快捷键（如 ["cmd", "s"] 或 ["ctrl", "c"]，至少 2 个键）。',
      inputSchema: {
        type: 'object',
        properties: {
          target: { type: 'object' },
          pid: { type: 'integer' },
          window_id: { type: 'integer' },
          element_token: { type: 'string' },
          x: { type: 'number' },
          y: { type: 'number' },
          keys: { type: 'array', items: { type: 'string' }, minItems: 2 },
          scope: { type: 'string', enum: ['window', 'desktop'] },
          delivery_mode: { type: 'string', enum: ['background', 'foreground'] }
        },
        required: ['keys']
      }
    }),
    defineDriverTool({
      name: 'cua_scroll',
      driverMethod: 'scroll',
      description: '在目标窗口内执行滚轮滚动，指定 direction（up/down/left/right）与 amount（1-50）。',
      inputSchema: {
        type: 'object',
        properties: {
          target: { type: 'object' },
          pid: { type: 'integer' },
          window_id: { type: 'integer' },
          element_token: { type: 'string' },
          x: { type: 'number' },
          y: { type: 'number' },
          relative: { type: 'boolean', description: '设为 true 时，(x, y) 为 0..999 全屏相对坐标。' },
          direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
          amount: { type: 'integer', minimum: 1, maximum: 50 },
          by: { type: 'string', enum: ['line', 'page'] },
          scope: { type: 'string', enum: ['window', 'desktop'] },
          delivery_mode: { type: 'string', enum: ['background', 'foreground'] }
        },
        required: ['direction']
      }
    }),
    defineDriverTool({
      name: 'cua_drag',
      driverMethod: 'drag',
      description: '执行真实鼠标按下-拖拽-释放（支持 relative: true 的 0..999 全屏相对坐标，无需 pid/window_id，默认 duration_ms=300）。画多段连续图形请优先使用 cua_draw_path。',
      inputSchema: {
        type: 'object',
        properties: {
          target: { type: 'object' },
          pid: { type: 'integer' },
          window_id: { type: 'integer' },
          from_x: { type: 'number' },
          from_y: { type: 'number' },
          to_x: { type: 'number' },
          to_y: { type: 'number' },
          relative: { type: 'boolean', description: '设为 true 时，起终点为 0..999 全屏相对坐标（推荐）。' },
          button: { type: 'string', enum: ['left', 'right', 'middle'] },
          duration_ms: { type: 'integer' },
          steps: { type: 'integer' },
          scope: { type: 'string', enum: ['window', 'desktop'] },
          delivery_mode: { type: 'string', enum: ['background', 'foreground'] }
        },
        required: ['from_x', 'from_y', 'to_x', 'to_y']
      }
    }),
    defineDriverTool({
      name: 'cua_move_cursor',
      driverMethod: 'move_cursor',
      description: '将真实系统鼠标光标移动到屏幕指定位置（支持 relative: true 的 0..999 全屏相对坐标或截图像素坐标）。',
      inputSchema: {
        type: 'object',
        properties: {
          target: { type: 'object' },
          pid: { type: 'integer' },
          window_id: { type: 'integer' },
          x: { type: 'number' },
          y: { type: 'number' },
          relative: { type: 'boolean', description: '设为 true 时，(x, y) 为 0..999 全屏相对坐标。' },
          scope: { type: 'string', enum: ['window', 'desktop'] },
          delivery_mode: { type: 'string', enum: ['background', 'foreground'] }
        },
        required: ['x', 'y']
      }
    }),
    defineDriverTool({
      name: 'cua_invoke_menu',
      driverMethod: 'invoke_menu',
      backgroundOnly: true,
      description: '通过原生菜单路径触发目标窗口的菜单项（如 ["File", "Save As..."]）。',
      inputSchema: {
        type: 'object',
        properties: {
          pid: { type: 'integer' },
          window_id: { type: 'integer' },
          path: { type: 'array', items: { type: 'string' } },
          delivery_mode: { type: 'string', enum: ['background', 'foreground'] }
        },
        required: ['pid', 'window_id', 'path']
      }
    }),
    defineDriverTool({
      name: 'cua_verify_state',
      driverMethod: 'verify_state',
      backgroundOnly: true,
      description: '轮询等待窗口中指定控件或状态满足预期条件（最多 10 秒）。expect 数组每项格式为 { element: { selector: { label_contains?, role? }, exists?: true, enabled?, selected?, value_equals? } } 或 { window: { exists: true } }。',
      inputSchema: {
        type: 'object',
        properties: {
          pid: { type: 'integer' },
          window_id: { type: 'integer' },
          expect: {
            type: 'array',
            minItems: 1,
            maxItems: 8,
            items: {
              type: 'object',
              properties: {
                element: { type: 'object' },
                window: { type: 'object' }
              }
            }
          },
          timeout_ms: { type: 'integer', minimum: 0, maximum: 10000 },
          stable_samples: { type: 'integer', minimum: 1, maximum: 5 },
          include_screenshot: { type: 'boolean' }
        },
        required: ['pid', 'window_id', 'expect']
      }
    }),
    defineDriverTool({
      name: 'cua_zoom',
      driverMethod: 'zoom',
      description: '放大裁剪窗口截图的局部矩形区域（x1, y1, x2, y2）以精准看清密集按钮或表格数字。',
      inputSchema: {
        type: 'object',
        properties: {
          pid: { type: 'integer' },
          window_id: { type: 'integer' },
          x1: { type: 'number' },
          y1: { type: 'number' },
          x2: { type: 'number' },
          y2: { type: 'number' }
        },
        required: ['window_id', 'x1', 'y1', 'x2', 'y2']
      }
    }),
    defineDriverTool({
      name: 'cua_get_screen_size',
      driverMethod: 'get_screen_size',
      description: '读取主显示器的逻辑分辨率（宽×高）与 Retina 缩放倍率，便于精准分屏摆放窗口。',
      inputSchema: { type: 'object', properties: {} }
    }),
    defineDriverTool({
      name: 'cua_set_window_frame',
      driverMethod: 'set_window_frame',
      description: '调整指定桌面窗口的位置和尺寸（x, y, width, height，坐标系与 cua_list_windows 一致），可用于放大被裁切的窗口或左右分屏排版以便操作与观察。',
      inputSchema: {
        type: 'object',
        properties: {
          pid: { type: 'integer' },
          window_id: { type: 'integer' },
          x: { type: 'number' },
          y: { type: 'number' },
          width: { type: 'number', minimum: 1 },
          height: { type: 'number', minimum: 1 }
        },
        required: ['pid', 'window_id', 'x', 'y', 'width', 'height']
      }
    }),
    defineDriverTool({
      name: 'cua_clipboard_read',
      driverMethod: 'clipboard_read',
      description: '读取系统剪贴板中的文本或类型信息（高敏操作，需用户授权确认）。',
      inputSchema: {
        type: 'object',
        properties: {
          include_text: { type: 'boolean', default: true }
        }
      }
    }),
    defineDriverTool({
      name: 'cua_clipboard_write',
      driverMethod: 'clipboard_write',
      description: '将纯文本、本地图片或文件路径写入系统剪贴板（适合在中文输入法拦截打字或需要输入多行中文/公式/路径时，写入后用 Ctrl+V / Cmd+V 精准粘贴）。',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          image_path: { type: 'string' },
          file_path: { type: 'string' }
        }
      }
    })
  ]

  const cfg = options.config()
  // Keep provider enabled/available so `cua_setup_status` is always discoverable
  // by the model; all operational CUA tools remain strictly gated by `shouldAdvertise`.
  return {
    id: 'cua-driver',
    kind: 'gui',
    enabled: true,
    available: true,
    ...(!cfg.enabled ? { reason: 'CUA Driver is disabled' } : cfg.state !== 'ready' ? { reason: cfg.message || `CUA Driver state: ${cfg.state}` } : {}),
    tools
  }
}

const DRIVER_ARG_ALLOWLIST: Record<string, readonly string[]> = {
  check_permissions: ['probe_direct_capture', 'prompt', 'session'],
  list_apps: ['session'],
  list_windows: ['app', 'on_screen_only', 'pid', 'session'],
  get_screen_size: ['session'],
  get_cursor_position: ['session'],
  set_window_frame: ['height', 'pid', 'session', 'width', 'window_id', 'x', 'y'],
  get_window_state: [
    'capture_mode', 'display_only', 'full_output', 'include_accessibility_tree', 'include_screenshot',
    'max_depth', 'max_dimension', 'max_elements', 'max_image_dimension', 'pid', 'query',
    'screenshot_format', 'screenshot_out_file', 'screenshot_quality', 'session', 'since',
    'timeout_ms', 'tree_format', 'verbose', 'window_id'
  ],
  get_desktop_state: ['max_image_dimension', 'screenshot_out_file', 'session'],
  launch_app: ['additional_arguments', 'bundle_id', 'creates_new_application_instance', 'name', 'session', 'urls', 'webkit_inspector_port'],
  bring_to_front: ['pid', 'session', 'window_id'],
  click: [
    'action', 'button', 'capture_id', 'count', 'debug_image_out', 'delivery_mode', 'element_token',
    'from_zoom', 'modifier', 'pid', 'post_action_wait', 'scope', 'session', 'target', 'ui_tree_revision',
    'window_id', 'x', 'y'
  ],
  double_click: ['delivery_mode', 'element_token', 'pid', 'post_action_wait', 'session', 'ui_tree_revision', 'window_id', 'x', 'y'],
  right_click: ['delivery_mode', 'element_token', 'modifier', 'pid', 'post_action_wait', 'session', 'ui_tree_revision', 'window_id', 'x', 'y'],
  set_value: ['element_token', 'pid', 'post_action_wait', 'session', 'ui_tree_revision', 'value', 'window_id'],
  type_text: ['delay_ms', 'delivery_mode', 'element_token', 'literal', 'locked_input', 'pid', 'post_action_wait', 'scope', 'session', 'target', 'text', 'ui_tree_revision', 'window_id', 'x', 'y'],
  press_key: ['delivery_mode', 'element_token', 'key', 'locked_input', 'modifiers', 'pid', 'post_action_wait', 'scope', 'session', 'target', 'ui_tree_revision', 'window_id', 'x', 'y'],
  hotkey: ['delivery_mode', 'element_token', 'keys', 'pid', 'post_action_wait', 'scope', 'session', 'target', 'ui_tree_revision', 'window_id', 'x', 'y'],
  scroll: ['amount', 'by', 'delivery_mode', 'direction', 'element_token', 'pid', 'post_action_wait', 'scope', 'session', 'target', 'ui_tree_revision', 'window_id', 'x', 'y'],
  drag: ['button', 'delivery_mode', 'duration_ms', 'from_x', 'from_y', 'from_zoom', 'modifier', 'pid', 'post_action_wait', 'scope', 'session', 'steps', 'target', 'to_x', 'to_y', 'ui_tree_revision', 'window_id'],
  move_cursor: ['cursor_id', 'delivery_mode', 'scope', 'session', 'target', 'x', 'y'],
  invoke_menu: ['delivery_mode', 'path', 'pid', 'session', 'window_id'],
  clipboard_read: ['include_text', 'session'],
  clipboard_write: ['file_path', 'image_path', 'session', 'text'],
  verify_state: ['expect', 'include_screenshot', 'pid', 'session', 'stable_samples', 'timeout_ms', 'window_id'],
  zoom: ['pid', 'session', 'window_id', 'x1', 'x2', 'y1', 'y2'],
  run_steps: ['app', 'delay_ms', 'delivery_mode', 'foreground_fallback', 'observe', 'pid', 'session', 'steps', 'window', 'window_id'],
  start_session: ['capture_scope', 'cursor_badge', 'cursor_motion', 'cursor_theme', 'session'],
  end_session: ['session']
}

// Windows cua-driver.exe v0.76.1 enforces strict additionalProperties: false per tool
// and omits macOS-only fields (`session` on launch_app/list_windows/bring_to_front/zoom/etc.,
// `target`, `post_action_wait`, `locked_input`, `debug_image_out`, `probe_direct_capture`).
const WINDOWS_DRIVER_ARG_ALLOWLIST: Record<string, readonly string[]> = {
  check_permissions: ['prompt'],
  list_apps: [],
  list_windows: ['app', 'on_screen_only', 'pid'],
  get_screen_size: [],
  get_cursor_position: [],
  set_window_frame: ['height', 'pid', 'width', 'window_id', 'x', 'y'],
  get_window_state: [
    'capture_mode', 'display_only', 'full_output', 'include_accessibility_tree', 'include_screenshot',
    'max_depth', 'max_dimension', 'max_elements', 'max_image_dimension', 'pid', 'query',
    'screenshot_out_file', 'session', 'since', 'timeout_ms', 'tree_format', 'window_id'
  ],
  get_desktop_state: ['max_image_dimension', 'screenshot_out_file', 'session'],
  launch_app: [
    'additional_arguments', 'aumid', 'bundle_id', 'creates_new_application_instance',
    'launch_path', 'name', 'path', 'start_minimized', 'urls', 'webkit_inspector_port'
  ],
  bring_to_front: ['pid', 'window_id'],
  click: [
    'action', 'button', 'capture_id', 'count', 'delivery_mode', 'element_token',
    'from_zoom', 'modifier', 'pid', 'scope', 'session', 'window_id', 'x', 'y'
  ],
  double_click: ['delivery_mode', 'element_token', 'from_zoom', 'modifier', 'pid', 'session', 'window_id', 'x', 'y'],
  right_click: ['delivery_mode', 'element_token', 'from_zoom', 'modifier', 'pid', 'session', 'window_id', 'x', 'y'],
  set_value: ['delivery_mode', 'element_token', 'pid', 'session', 'value', 'window_id'],
  type_text: ['delay_ms', 'delivery_mode', 'element_token', 'literal', 'pid', 'scope', 'session', 'text', 'window_id', 'x', 'y'],
  press_key: ['delivery_mode', 'element_token', 'key', 'modifiers', 'pid', 'scope', 'session', 'window_id', 'x', 'y'],
  hotkey: ['delivery_mode', 'element_token', 'keys', 'pid', 'scope', 'session', 'window_id', 'x', 'y'],
  scroll: ['amount', 'by', 'delivery_mode', 'direction', 'element_token', 'pid', 'scope', 'session', 'window_id', 'x', 'y'],
  drag: ['button', 'delivery_mode', 'duration_ms', 'from_x', 'from_y', 'from_zoom', 'modifier', 'pid', 'scope', 'session', 'steps', 'to_x', 'to_y', 'window_id'],
  move_cursor: ['cursor_id', 'scope', 'session', 'x', 'y'],
  invoke_menu: ['delivery_mode', 'path', 'pid', 'window_id'],
  clipboard_read: ['include_text'],
  clipboard_write: ['file_path', 'image_path', 'text'],
  verify_state: ['expect', 'include_screenshot', 'pid', 'session', 'stable_samples', 'timeout_ms', 'window_id'],
  zoom: ['pid', 'session', 'window_id', 'x1', 'x2', 'y1', 'y2'],
  run_steps: ['app', 'delay_ms', 'delivery_mode', 'foreground_fallback', 'observe', 'pid', 'session', 'steps', 'window', 'window_id'],
  start_session: ['capture_scope', 'cursor_badge', 'cursor_motion', 'cursor_theme', 'session'],
  end_session: ['session']
}

function driverArgAllowlist(method: string, platform: NodeJS.Platform): readonly string[] | undefined {
  return platform === 'win32' ? (WINDOWS_DRIVER_ARG_ALLOWLIST[method] ?? DRIVER_ARG_ALLOWLIST[method]) : DRIVER_ARG_ALLOWLIST[method]
}

const DELIVERY_MODE_TOOLS = new Set([
  'click', 'double_click', 'right_click', 'type_text', 'press_key', 'hotkey',
  'scroll', 'drag', 'move_cursor', 'invoke_menu', 'run_steps'
])

const ELEMENT_TOKEN_OMITS_WINDOW_ID = new Set([
  'click', 'double_click', 'right_click', 'set_value', 'type_text'
])

const KEY_NAME_ALIASES: Record<string, string> = {
  arrowup: 'up',
  uparrow: 'up',
  up_arrow: 'up',
  arrowdown: 'down',
  downarrow: 'down',
  down_arrow: 'down',
  arrowleft: 'left',
  leftarrow: 'left',
  left_arrow: 'left',
  arrowright: 'right',
  rightarrow: 'right',
  right_arrow: 'right',
  esc: 'escape',
  return: 'enter',
  spacebar: 'space',
  ' ': 'space',
  back_space: 'backspace',
  del: 'delete',
  page_up: 'pageup',
  'page-up': 'pageup',
  pgup: 'pageup',
  page_down: 'pagedown',
  'page-down': 'pagedown',
  pgdn: 'pagedown',
  control: 'ctrl',
  super: 'win',
  windows: 'win',
  meta: 'cmd'
}

export function normalizeCuaKeyName(raw: string, platform: NodeJS.Platform = process.platform): string {
  const trimmed = raw.trim()
  if (!trimmed) return trimmed
  if (trimmed.length === 1 && trimmed !== ' ') return trimmed.toLowerCase()
  const lower = trimmed.toLowerCase()
  const mapped = KEY_NAME_ALIASES[lower] ?? lower
  if (platform === 'win32') {
    if (mapped === 'cmd' || mapped === 'command') return 'win'
    if (mapped === 'option' || mapped === 'opt') return 'alt'
  } else if (platform === 'darwin') {
    if (mapped === 'command' || mapped === 'super' || mapped === 'win') return 'cmd'
    if (mapped === 'opt') return 'option'
  }
  return mapped
}

const BUNDLE_ID_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+){2,}$/i

function toSafeInt(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value)
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10)
    if (Number.isSafeInteger(parsed)) return parsed
  }
  return undefined
}

function normalizeTargetObject(raw: unknown): Record<string, unknown> | undefined {
  if (!isRecord(raw)) return undefined
  if (raw.kind === 'desktop') {
    return {
      kind: 'desktop',
      ...(typeof raw.display_id === 'string' && raw.display_id.trim() ? { display_id: raw.display_id.trim() } : { display_id: 'primary' })
    }
  }
  if (raw.kind === 'window') {
    const pid = toSafeInt(raw.pid)
    const windowId = toSafeInt(raw.window_id ?? raw.windowId)
    return {
      kind: 'window',
      ...(pid !== undefined ? { pid } : {}),
      ...(windowId !== undefined ? { window_id: windowId } : {})
    }
  }
  return undefined
}

/**
 * Strictly normalizes RailWise tool arguments to match `cua-driver 0.76.1`'s
 * `additionalProperties: false` MCP JSON schemas.
 */
export function normalizeCuaDriverArgs(
  method: string,
  rawArgs: Record<string, unknown>,
  deliveryPreference: CuaDriverCapabilityConfig['deliveryPreference'] = 'foreground',
  platform: NodeJS.Platform = process.platform
): Record<string, unknown> {
  const working: Record<string, unknown> = { ...rawArgs }
  // Wrapper-only coordinate flag is consumed before forwarding (driver uses additionalProperties: false).
  delete working.relative

  // Coerce integer identifiers consistently (cua-driver rejects numeric strings).
  const pid = toSafeInt(working.pid)
  if (pid !== undefined) working.pid = pid
  else delete working.pid

  const windowId = toSafeInt(working.window_id ?? working.windowId)
  delete working.windowId
  if (windowId !== undefined) working.window_id = windowId
  else delete working.window_id

  if (working.target !== undefined) {
    const normalizedTarget = normalizeTargetObject(working.target)
    if (normalizedTarget) {
      if (platform === 'win32') {
        // Windows cua-driver.exe schemas omit nested `target` and take flat pid/window_id or scope:"desktop".
        if (normalizedTarget.kind === 'desktop') {
          working.scope = 'desktop'
          delete working.pid
          delete working.window_id
        } else if (normalizedTarget.kind === 'window') {
          if (working.pid === undefined && typeof normalizedTarget.pid === 'number') working.pid = normalizedTarget.pid
          if (working.window_id === undefined && typeof normalizedTarget.window_id === 'number') working.window_id = normalizedTarget.window_id
        }
        delete working.target
      } else {
        working.target = normalizedTarget
      }
    } else {
      delete working.target
    }
  }

  // Method-specific compatibility translations.
  if (method === 'get_desktop_state') {
    const cap = toSafeInt(working.max_image_dimension)
    working.max_image_dimension = cap !== undefined && cap > 0 ? cap : 1280
  } else if (method === 'get_window_state') {
    const wantsDiff = working.showDiff === true || working.show_diff === true
    delete working.showDiff
    delete working.show_diff
    if (wantsDiff && working.since === undefined) working.since = 'latest'
    for (const k of ['max_depth', 'max_dimension', 'max_elements', 'max_image_dimension', 'screenshot_quality', 'timeout_ms']) {
      const n = toSafeInt(working[k])
      if (n !== undefined) working[k] = n
      else delete working[k]
    }
    if (working.include_screenshot !== false && working.max_image_dimension === undefined) {
      working.max_image_dimension = 1280
    }
  } else if (method === 'launch_app') {
    if (typeof working.app === 'string' && working.app.trim()) {
      const appVal = working.app.trim()
      if (!working.bundle_id && !working.name) {
        if (BUNDLE_ID_RE.test(appVal)) working.bundle_id = appVal
        else working.name = appVal
      }
    }
    delete working.app
    delete working.background
  } else if (method === 'click') {
    if (working.count === undefined && working.click_count !== undefined) {
      const c = toSafeInt(working.click_count)
      if (c !== undefined && c >= 1) working.count = c
    } else if (working.count !== undefined) {
      const c = toSafeInt(working.count)
      if (c !== undefined && c >= 1) working.count = c
      else delete working.count
    }
    delete working.click_count
  } else if (method === 'press_key') {
    if (typeof working.key === 'string') {
      working.key = normalizeCuaKeyName(working.key, platform)
    }
    if (Array.isArray(working.modifiers)) {
      working.modifiers = working.modifiers
        .filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
        .map((m) => normalizeCuaKeyName(m, platform))
    }
  } else if (method === 'hotkey') {
    if (Array.isArray(working.keys)) {
      working.keys = working.keys
        .filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
        .map((k) => normalizeCuaKeyName(k, platform))
    }
  } else if (method === 'scroll') {
    if (!working.direction && (typeof working.delta_y === 'number' || typeof working.delta_x === 'number')) {
      const dy = typeof working.delta_y === 'number' ? working.delta_y : 0
      const dx = typeof working.delta_x === 'number' ? working.delta_x : 0
      if (Math.abs(dy) >= Math.abs(dx)) {
        working.direction = dy >= 0 ? 'down' : 'up'
        working.amount = Math.max(1, Math.min(50, Math.round(Math.abs(dy) || 3)))
      } else {
        working.direction = dx >= 0 ? 'right' : 'left'
        working.amount = Math.max(1, Math.min(50, Math.round(Math.abs(dx) || 3)))
      }
    }
    delete working.delta_x
    delete working.delta_y
    if (working.amount !== undefined) {
      const amt = toSafeInt(working.amount)
      if (amt !== undefined) working.amount = Math.max(1, Math.min(50, amt))
      else delete working.amount
    }
  } else if (method === 'drag') {
    const extractPt = (pt: unknown): { x?: number; y?: number } => {
      if (Array.isArray(pt) && pt.length >= 2) return { x: Number(pt[0]), y: Number(pt[1]) }
      if (isRecord(pt)) return { x: typeof pt.x === 'number' ? pt.x : undefined, y: typeof pt.y === 'number' ? pt.y : undefined }
      return {}
    }
    if (working.from !== undefined) {
      const p = extractPt(working.from)
      if (working.from_x === undefined && typeof p.x === 'number' && Number.isFinite(p.x)) working.from_x = p.x
      if (working.from_y === undefined && typeof p.y === 'number' && Number.isFinite(p.y)) working.from_y = p.y
      delete working.from
    }
    if (working.to !== undefined) {
      const p = extractPt(working.to)
      if (working.to_x === undefined && typeof p.x === 'number' && Number.isFinite(p.x)) working.to_x = p.x
      if (working.to_y === undefined && typeof p.y === 'number' && Number.isFinite(p.y)) working.to_y = p.y
      delete working.to
    }
    for (const k of ['duration_ms', 'steps']) {
      const n = toSafeInt(working[k])
      if (n !== undefined) working[k] = n
      else delete working[k]
    }
  } else if (method === 'verify_state') {
    for (const [k, min, max] of [['timeout_ms', 0, 10000], ['stable_samples', 1, 5]] as const) {
      if (working[k] !== undefined) {
        const n = toSafeInt(working[k])
        if (n !== undefined) working[k] = Math.max(min, Math.min(max, n))
        else delete working[k]
      }
    }
    if (Array.isArray(working.expect)) {
      working.expect = working.expect.map((item) => {
        if (!isRecord(item)) return item
        if (isRecord(item.element) || isRecord(item.window)) {
          return {
            ...(isRecord(item.element) ? { element: item.element } : {}),
            ...(isRecord(item.window) ? { window: item.window } : {})
          }
        }
        // Translate flat shorthand { text/name/label_contains, role, value, enabled, selected } into cua-driver's nested element predicate.
        const label =
          typeof item.label_contains === 'string'
            ? item.label_contains
            : typeof item.text === 'string'
              ? item.text
              : typeof item.name === 'string'
                ? item.name
                : undefined
        const role = typeof item.role === 'string' && item.role.trim() ? item.role.trim() : undefined
        const selector: Record<string, unknown> = {}
        if (label && label.trim()) selector.label_contains = label.trim()
        if (role) selector.role = role
        const element: Record<string, unknown> = { selector }
        if (typeof item.enabled === 'boolean') element.enabled = item.enabled
        if (typeof item.selected === 'boolean') element.selected = item.selected
        if (typeof item.value_equals === 'string') element.value_equals = item.value_equals
        else if (typeof item.value === 'string') element.value_equals = item.value
        if (typeof item.exists === 'boolean') element.exists = item.exists
        else if (Object.keys(element).length === 1) element.exists = true
        return { element }
      })
    }
  } else if (method === 'run_steps') {
    if (working.foreground_fallback === undefined && deliveryPreference === 'smart_background') {
      working.foreground_fallback = true
    }
    if (working.delay_ms !== undefined) {
      const d = toSafeInt(working.delay_ms)
      if (d !== undefined) working.delay_ms = Math.max(0, Math.min(2000, d))
      else delete working.delay_ms
    }
    const batchDeliveryMode =
      working.delivery_mode === 'foreground' || working.delivery_mode === 'background'
        ? working.delivery_mode
        : deliveryPreference === 'foreground'
          ? 'foreground'
          : 'background'
    const batchHasWindowTarget =
      working.pid !== undefined ||
      working.window_id !== undefined ||
      typeof working.app === 'string' ||
      typeof working.window === 'string'
    if (Array.isArray(working.steps)) {
      working.steps = working.steps.map((step) => {
        if (!isRecord(step)) return step
        const stepTool = typeof step.tool === 'string' ? step.tool : undefined
        if (stepTool && isRecord(step.args)) {
          const hadExplicitStepMode = step.args.delivery_mode === 'foreground' || step.args.delivery_mode === 'background'
          const stepInputArgs: Record<string, unknown> = batchHasWindowTarget
            ? { ...step.args }
            : step.args
          // When run_steps targets a window (pid/window_id), cua-driver rejects any inner
          // step that carries `scope: "desktop"` ("desktop scope cannot be combined with pid or window_id").
          if (batchHasWindowTarget) {
            if (stepInputArgs.scope === 'desktop') delete stepInputArgs.scope
            if (isRecord(stepInputArgs.target) && stepInputArgs.target.kind === 'desktop') delete stepInputArgs.target
          }
          const normalizedStepArgs = normalizeCuaDriverArgs(
            stepTool,
            stepInputArgs,
            batchHasWindowTarget ? 'smart_background' : (batchDeliveryMode === 'foreground' ? 'foreground' : deliveryPreference),
            platform
          )
          if (batchHasWindowTarget && normalizedStepArgs.scope === 'desktop') {
            delete normalizedStepArgs.scope
          }
          // Never force an inner step to 'background' when the caller explicitly asked
          // run_steps for 'foreground' (or when inner step omitted delivery_mode).
          if (!hadExplicitStepMode && batchDeliveryMode === 'foreground' && DELIVERY_MODE_TOOLS.has(stepTool) && normalizedStepArgs.scope !== 'desktop') {
            normalizedStepArgs.delivery_mode = 'foreground'
          }
          return {
            ...step,
            args: normalizedStepArgs
          }
        }
        return step
      })
    }
  }

  // Per cua-driver 0.76.1 schema: omit window_id when element_token is supplied (token carries it).
  if (typeof working.element_token === 'string' && working.element_token.trim() && ELEMENT_TOKEN_OMITS_WINDOW_ID.has(method)) {
    delete working.window_id
    if (isRecord(working.target) && working.target.kind === 'window') {
      delete working.target
    }
  }

  // Desktop-scope invariant: per cua-driver Windows drag.rs / click.rs, desktop
  // SendInput routing requires `scope: "desktop"` WITHOUT `pid` or `window_id`
  // (and without `delivery_mode` or `target` conflicts).
  if (DESKTOP_SCOPE_TOOLS.has(method)) {
    const hasWindowTarget =
      working.pid !== undefined ||
      working.window_id !== undefined ||
      typeof working.element_token === 'string' ||
      (isRecord(working.target) && working.target.kind === 'window')
    if (working.scope === 'desktop' || (isRecord(working.target) && working.target.kind === 'desktop')) {
      working.scope = 'desktop'
      delete working.pid
      delete working.window_id
      delete working.target
      delete working.delivery_mode
    } else if (deliveryPreference === 'foreground' && !hasWindowTarget) {
      working.scope = 'desktop'
      delete working.delivery_mode
    }
  }

  // Default delivery_mode for tools that accept it on this platform.
  const allowed = driverArgAllowlist(method, platform)
  if (DELIVERY_MODE_TOOLS.has(method) && working.delivery_mode === undefined && (!allowed || allowed.includes('delivery_mode'))) {
    if (working.scope !== 'desktop') {
      working.delivery_mode = deliveryPreference === 'foreground' ? 'foreground' : 'background'
    }
  }

  // Enforce strict per-method, per-platform property allowlist to satisfy additionalProperties: false.
  if (!allowed) return working
  const allowedSet = new Set(allowed)
  const sanitized: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(working)) {
    if (value !== undefined && allowedSet.has(key)) {
      sanitized[key] = value
    }
  }
  return sanitized
}

function shouldEscalateToForeground(rawResult: unknown): boolean {
  if (!isRecord(rawResult)) return false
  const isErr = rawResult.isError === true
  const text = extractTextSummary(rawResult)
  if (!isErr && !text) return false
  if (BACKGROUND_UNAVAILABLE_RE.test(text)) return true
  const structured = isRecord(rawResult.structuredContent) ? rawResult.structuredContent : undefined
  if (structured) {
    const code = String(structured.error_code ?? structured.code ?? structured.error ?? '')
    if (BACKGROUND_UNAVAILABLE_RE.test(code)) return true
  }
  return false
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function parseBounds(value: unknown): CuaWindowBounds | undefined {
  if (!isRecord(value)) return undefined
  const x = typeof value.x === 'number' ? value.x : undefined
  const y = typeof value.y === 'number' ? value.y : undefined
  const width = typeof value.width === 'number' ? value.width : typeof value.w === 'number' ? value.w : undefined
  const height = typeof value.height === 'number' ? value.height : typeof value.h === 'number' ? value.h : undefined
  if (x === undefined || y === undefined || width === undefined || height === undefined) return undefined
  if (![x, y, width, height].every(Number.isFinite) || width < 0 || height < 0) return undefined
  return { x, y, width, height }
}

function parseDriverStructuredPayload(raw: unknown): Record<string, unknown> | unknown[] | null {
  if (!raw || typeof raw !== 'object') return null
  if (Array.isArray(raw)) return raw
  const record = raw as Record<string, unknown>
  if (isRecord(record.structuredContent)) return record.structuredContent
  if (Array.isArray(record.content)) {
    for (const part of record.content) {
      if (isRecord(part) && part.type === 'text' && typeof part.text === 'string') {
        const trimmed = part.text.trim()
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
          try {
            const parsed = JSON.parse(trimmed)
            if (parsed && typeof parsed === 'object') return parsed as Record<string, unknown> | unknown[]
          } catch { /* plain text snapshot */ }
        }
      }
    }
  }
  return record
}

function extractTextSummary(raw: unknown): string {
  if (typeof raw === 'string') return raw
  if (isRecord(raw) && Array.isArray(raw.content)) {
    const texts = raw.content
      .filter((p): p is { type: 'text'; text: string } => isRecord(p) && p.type === 'text' && typeof p.text === 'string')
      .map((p) => p.text)
    if (texts.length) return texts.join('\n')
  }
  return ''
}

function formatReadableKeyName(raw: string): string {
  const k = raw.trim().toLowerCase()
  if (!k) return ''
  switch (k) {
    case 'up':
    case 'arrowup':
      return '↑'
    case 'down':
    case 'arrowdown':
      return '↓'
    case 'left':
    case 'arrowleft':
      return '←'
    case 'right':
    case 'arrowright':
      return '→'
    case 'return':
    case 'enter':
      return '回车'
    case 'space':
      return '空格'
    case 'escape':
    case 'esc':
      return 'Esc'
    case 'tab':
      return 'Tab'
    case 'cmd':
    case 'command':
    case 'meta':
      return 'Cmd'
    case 'ctrl':
    case 'control':
      return 'Ctrl'
    case 'opt':
    case 'option':
    case 'alt':
      return 'Option'
    case 'shift':
      return 'Shift'
    default:
      return k.length === 1 ? k.toUpperCase() : raw.trim()
  }
}

function formatCuaActivitySummary(
  method: string,
  target: {
    appName?: string
    windowTitle?: string
    actionLabel?: string
    stepLabels?: string[]
  },
  rawArgs: Record<string, unknown>
): string {
  const app = target.windowTitle && target.appName && target.windowTitle !== target.appName
    ? `${target.appName}`
    : target.appName || target.windowTitle || ''
  const wrappedApp = app ? `「${app}」` : ''
  switch (method) {
    case 'check_permissions':
      return '检查桌面操控权限'
    case 'list_apps':
      return '扫描桌面运行中的应用'
    case 'list_windows':
      return app ? `查找${wrappedApp}窗口` : '扫描桌面窗口'
    case 'launch_app':
      return app ? `启动${wrappedApp}` : '启动桌面应用'
    case 'bring_to_front':
      return app ? `将${wrappedApp}切到前台` : '切换目标窗口到前台'
    case 'get_window_state':
      return app ? `读取${wrappedApp}当前画面` : '读取窗口画面'
    case 'get_desktop_state':
      return '截取桌面画面'
    case 'click':
      return target.actionLabel
        ? `点击${wrappedApp}「${target.actionLabel}」`
        : `点击${wrappedApp || '界面控件'}`
    case 'double_click':
      return target.actionLabel
        ? `双击${wrappedApp}「${target.actionLabel}」`
        : `双击${wrappedApp || '界面控件'}`
    case 'right_click':
      return target.actionLabel
        ? `右键点击${wrappedApp}「${target.actionLabel}」`
        : `右键点击${wrappedApp || '界面控件'}`
    case 'type_text':
    case 'set_value':
      return `在${wrappedApp || '目标窗口'}输入内容`
    case 'press_key': {
      const keyLabel = formatReadableKeyName(typeof rawArgs.key === 'string' ? rawArgs.key : '')
      return keyLabel
        ? `在${wrappedApp || '目标窗口'}按下 ${keyLabel}`
        : `向${wrappedApp || '目标窗口'}发送按键`
    }
    case 'hotkey': {
      const combo = Array.isArray(rawArgs.keys)
        ? rawArgs.keys.map((k) => formatReadableKeyName(String(k))).filter(Boolean).join('+')
        : ''
      return combo
        ? `在${wrappedApp || '目标窗口'}按下 ${combo}`
        : `向${wrappedApp || '目标窗口'}发送快捷键`
    }
    case 'scroll':
      return `滚动${wrappedApp || '窗口'}视图`
    case 'drag':
      return `在${wrappedApp || '窗口'}执行鼠标拖拽`
    case 'move_cursor':
      return `移动鼠标到${wrappedApp || '目标位置'}`
    case 'get_screen_size':
      return '读取屏幕分辨率'
    case 'set_window_frame':
      return app ? `调整${wrappedApp}窗口位置与尺寸` : '调整窗口位置与尺寸'
    case 'clipboard_read':
      return '读取系统剪贴板'
    case 'clipboard_write':
      return '写入系统剪贴板'
    case 'invoke_menu':
      return `调用${wrappedApp || '应用'}菜单`
    case 'verify_state':
      return `核对${wrappedApp || '窗口'}状态`
    case 'zoom':
      return `放大查看${wrappedApp || '界面'}局部`
    case 'run_steps': {
      const count = Array.isArray(rawArgs.steps) ? rawArgs.steps.length : target.stepLabels?.length ?? 0
      if (target.stepLabels && target.stepLabels.length > 0) {
        const trail = target.stepLabels.slice(0, 8).join(' → ')
        const suffix = target.stepLabels.length > 8 ? `…（共 ${count || target.stepLabels.length} 步）` : ''
        return `操作${wrappedApp}：${trail}${suffix}`
      }
      return count > 0 ? `在${wrappedApp || '目标窗口'}连续执行 ${count} 步操作` : `批量操作${wrappedApp || '目标窗口'}`
    }
    default:
      return app ? `操作${wrappedApp}` : `执行桌面操作`
  }
}

function stripInternalElementsFromResult(raw: unknown): unknown {
  if (!isRecord(raw) || !isRecord(raw.structuredContent) || !('elements' in raw.structuredContent)) {
    return raw
  }
  const { elements: _elements, observations: _observations, ...restStructured } = raw.structuredContent
  const snapshotId = typeof restStructured.snapshot_id === 'string' && restStructured.snapshot_id.trim()
    ? restStructured.snapshot_id.trim()
    : undefined
  // When cua-driver runs with `tree_format: 'both'`, it omits the markdown header line
  // explaining `element_token for row [N] = <snapshot_id>:N`. Restore that single line
  // after stripping `elements` so the LLM always formats valid element_tokens!
  let nextContent = raw.content
  if (snapshotId && Array.isArray(raw.content)) {
    const tokenHintLine = `element_token for row [N] = ${snapshotId}:N (row [1] is "${snapshotId}:1")`
    let injected = false
    nextContent = raw.content.map((part) => {
      if (!injected && isRecord(part) && part.type === 'text' && typeof part.text === 'string' && part.text.includes(`snapshot_id=${snapshotId}`) && !part.text.includes('element_token for row')) {
        injected = true
        const nl = part.text.indexOf('\n')
        const updatedText = nl >= 0
          ? `${part.text.slice(0, nl + 1)}${tokenHintLine}\n${part.text.slice(nl + 1)}`
          : `${part.text}\n${tokenHintLine}`
        return { ...part, text: updatedText }
      }
      return part
    })
  }
  return {
    ...raw,
    content: nextContent,
    structuredContent: {
      ...restStructured,
      tree_format: 'markdown'
    }
  }
}

function appendDesktopCoordinateGuide(output: unknown, frame: CachedDesktopFrame): unknown {
  const guide = `[Desktop Coordinate Guide] screenshot=${frame.deliveredWidth}x${frame.deliveredHeight} (screen=${frame.screenWidth}x${frame.screenHeight}). Recommend passing relative: true with integer coordinates [0..999] (0,0 top-left -> 999,999 bottom-right), or exact screenshot pixels [0..${frame.deliveredWidth - 1}, 0..${frame.deliveredHeight - 1}]. No pid/window_id needed for desktop actions. Ignore RailWise AI's own compact dark floating control bar ("回到应用" / "停止接管") at the screen edge and the "CUA" cursor badge — never click them.`
  if (isRecord(output) && Array.isArray(output.content)) {
    return {
      ...output,
      content: [...output.content, { type: 'text', text: guide }]
    }
  }
  return output
}

function applyTreeDiffToWindowResult(
  engine: CuaTreeDiffEngine,
  windowKey: string,
  output: unknown
): unknown {
  if (!isRecord(output) || !Array.isArray(output.content)) return output
  let changed = false
  const nextContent = output.content.map((part) => {
    if (!isRecord(part) || part.type !== 'text' || typeof part.text !== 'string') return part
    const snapMatch = /snapshot_id["']?\s*[:=]\s*["']?([A-Za-z0-9_-]+)/i.exec(part.text)
    const diffed = engine.process({
      windowKey,
      text: part.text,
      snapshotId: snapMatch?.[1],
      showDiff: true
    })
    if (diffed.mode === 'computed_diff' || diffed.mode === 'unchanged') {
      changed = true
      return { ...part, text: diffed.text }
    }
    return part
  })
  return changed ? { ...output, content: nextContent } : output
}
