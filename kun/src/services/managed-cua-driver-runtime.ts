import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { createHash } from 'node:crypto'
import {
  CuaDriverCapabilityConfig,
  type CuaActivitySnapshot
} from '../contracts/cua-driver.js'
import { readOptionalKunConfigFile } from '../config/kun-config.js'
import {
  buildCuaDriverToolProvider,
  type CuaDriverCallClient
} from '../adapters/tool/cua-driver-tool-provider.js'
import type { CapabilityToolProvider } from '../adapters/tool/capability-registry.js'
import { CuaCodeSandboxManager } from './cua-code-sandbox.js'
import { CuaTreeDiffEngine } from './cua-tree-diff.js'
import { Win32PointerDriver } from './win32-pointer-driver.js'

export type ManagedCuaDriverClientHandle = CuaDriverCallClient & {
  close(): Promise<void>
}

export type ManagedCuaDriverRuntimeOptions = {
  config?: CuaDriverCapabilityConfig
  configPath: string
  dataDir: string
  hostBundleId?: string
  selfPids?: () => ReadonlySet<number>
  apply: (provider: CapabilityToolProvider) => void
  onActivity?: (snapshot: CuaActivitySnapshot) => void
  clientFactory?: (config: CuaDriverCapabilityConfig) => Promise<ManagedCuaDriverClientHandle>
  nowIso?: () => string
}

const DEFAULT_MAC_HOST_BUNDLE_ID = 'com.wangjiawei508.workgpt'
export const DEFAULT_CUA_CURSOR_SESSION = 'RailWise AI'

const SESSION_ENDED_ERROR_RE = /\bsession_ended\b|\bsession_not_started\b|\bsession\b[^.\n]*(?:has ended|ended|expired|tombstoned|not started)/i
const TRANSPORT_DEAD_ERROR_RE = /connection closed|not connected|\bepipe\b|\beof\b|broken pipe|request timed out|mcp error -3200[01]|transport.*closed|channel closed/i
const SLOW_NON_FATAL_TIMEOUT_TOOLS = new Set(['list_apps', 'check_permissions'])
const HARD_TRANSPORT_DEAD_ERROR_RE = /connection closed|not connected|\bepipe\b|\beof\b|broken pipe|mcp error -32000|transport.*closed|channel closed/i
const RETRYABLE_OBSERVE_TOOLS = new Set([
  'get_desktop_state',
  'get_window_state',
  'list_windows',
  'list_apps',
  'get_screen_size',
  'get_cursor_position',
  'check_permissions'
])

function isSessionEndedToolResult(res: unknown): boolean {
  if (!res || typeof res !== 'object') return false
  const rec = res as Record<string, unknown>
  if (rec.isError !== true) return false
  const parts: string[] = []
  if (Array.isArray(rec.content)) {
    for (const item of rec.content) {
      if (item && typeof item === 'object' && typeof (item as { text?: unknown }).text === 'string') {
        parts.push((item as { text: string }).text)
      }
    }
  }
  if (rec.structuredContent && typeof rec.structuredContent === 'object') {
    try {
      parts.push(JSON.stringify(rec.structuredContent))
    } catch { /* ignore */ }
  }
  return SESSION_ENDED_ERROR_RE.test(parts.join('\n'))
}

function isTransportFailureError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '')
  return TRANSPORT_DEAD_ERROR_RE.test(msg)
}

/**
 * Owns the managed `cua-driver mcp` subprocess lifecycle, isolated persistent
 * `cua_run_code` sandbox workers, tree-diff cache, and live activity state.
 */
export class ManagedCuaDriverRuntime {
  private config: CuaDriverCapabilityConfig
  private configurationFingerprint: string
  private currentProvider?: CapabilityToolProvider
  private client?: ManagedCuaDriverClientHandle
  private connecting?: Promise<ManagedCuaDriverClientHandle>
  private reviving?: Promise<void>
  private sessionNeedsRevive = false
  private latestActivity: CuaActivitySnapshot | null = null
  private readonly sandbox = new CuaCodeSandboxManager()
  private readonly treeDiff = new CuaTreeDiffEngine()
  private readonly win32Pointer = new Win32PointerDriver()
  private closed = false

  constructor(private readonly options: ManagedCuaDriverRuntimeOptions) {
    this.config = CuaDriverCapabilityConfig.parse(options.config ?? {})
    this.configurationFingerprint = fingerprintConfig(this.config)
  }

  state(): CuaDriverCapabilityConfig {
    return structuredClone(this.config)
  }

  identityFingerprint(): string {
    return this.configurationFingerprint
  }

  activity(): CuaActivitySnapshot | null {
    return this.latestActivity ? structuredClone(this.latestActivity) : null
  }

  /** Strictly read-only desktop telemetry snapshot used to verify interrupted CUA tool receipts without mutating desktop state. */
  async inspectDesktopReadonly(): Promise<Record<string, unknown>> {
    const cfg = this.config
    const snapshot: Record<string, unknown> = {
      enabled: cfg.enabled,
      state: cfg.state,
      deliveryPreference: cfg.deliveryPreference,
      activePhase: this.latestActivity?.phase ?? 'idle',
      ...(this.latestActivity?.appName ? { lastAppName: this.latestActivity.appName } : {})
    }
    if (!this.closed && this.client && cfg.enabled && cfg.state === 'ready') {
      try {
        const res = await this.client.callTool(
          { name: 'list_windows', arguments: { on_screen_only: true } },
          { timeout: 4_000 }
        )
        const text =
          res && typeof res === 'object' && Array.isArray((res as { content?: unknown[] }).content)
            ? ((res as { content: Array<{ type?: string; text?: string }> }).content.find((c) => c.type === 'text')?.text ?? '')
            : ''
        if (text) {
          snapshot.windowsSampleBytes = text.length
        }
      } catch { /* best-effort read-only check */ }
    }
    return snapshot
  }

  provider(): CapabilityToolProvider {
    if (this.currentProvider) return this.currentProvider
    this.currentProvider = buildCuaDriverToolProvider({
      config: () => this.config,
      dataDir: this.options.dataDir,
      getClient: () => this.ensureResilientClient(),
      sandbox: this.sandbox,
      treeDiff: this.treeDiff,
      ...(process.platform === 'win32' ? { win32Pointer: this.win32Pointer } : {}),
      selfPids: this.options.selfPids,
      nowIso: this.options.nowIso,
      onActivity: (snapshot) => {
        this.latestActivity = snapshot.phase === 'idle' ? null : snapshot
        this.options.onActivity?.(snapshot)
      }
    })
    return this.currentProvider
  }

  async refresh(): Promise<CuaDriverCapabilityConfig> {
    const saved = readOptionalKunConfigFile(this.options.configPath)?.config.capabilities.cuaDriver
    const next = CuaDriverCapabilityConfig.parse(saved ?? {})
    const nextFingerprint = fingerprintConfig(next)
    const executableChanged =
      next.executablePath !== this.config.executablePath ||
      next.executableHash !== this.config.executableHash ||
      next.source !== this.config.source ||
      (!next.enabled && this.config.enabled)

    this.config = next
    this.configurationFingerprint = nextFingerprint
    if (executableChanged) {
      await this.closeClient()
      this.treeDiff.clearAll()
    }
    this.currentProvider = undefined
    this.options.apply(this.provider())
    return this.state()
  }

  async stopThread(threadId: string): Promise<void> {
    this.sandbox.abortThread(threadId)
    const previous = this.latestActivity?.threadId === threadId ? this.latestActivity : undefined
    if (previous) {
      this.latestActivity = null
    }
    // Always broadcast idle for this thread so Electron HUD & renderer teardown
    // cannot miss turn completion even after races or reconnects.
    this.options.onActivity?.({
      sessionId: previous?.sessionId ?? `cua_${threadId}`,
      threadId,
      ...(previous?.turnId ? { turnId: previous.turnId } : {}),
      phase: 'idle',
      updatedAt: (this.options.nowIso ?? (() => new Date().toISOString()))()
    })
    await this.bestEffortEndSession(`cua_${threadId}`)
    await this.bestEffortEndSession(DEFAULT_CUA_CURSOR_SESSION)
    // Ending DEFAULT_CUA_CURSOR_SESSION tombstones "RailWise AI" inside cua-driver;
    // mark it for automatic start_session revival on the next turn so multi-turn CUA
    // conversations never fail with `session_ended`.
    if (this.client) {
      this.sessionNeedsRevive = true
    }
  }

  async emergencyStop(threadId?: string): Promise<{ stopped: boolean; clearedThreadId?: string; clearedTurnId?: string }> {
    const targetThreadId = threadId ?? this.latestActivity?.threadId
    const targetTurnId = this.latestActivity?.turnId
    if (targetThreadId) {
      this.sandbox.abortThread(targetThreadId)
    } else {
      this.sandbox.abortAll()
    }
    this.treeDiff.clearAll()
    this.win32Pointer.resetWorker()
    const previous = this.latestActivity
    this.latestActivity = null
    if (previous) {
      this.options.onActivity?.({
        sessionId: previous.sessionId,
        threadId: previous.threadId,
        turnId: previous.turnId,
        phase: 'idle',
        updatedAt: (this.options.nowIso ?? (() => new Date().toISOString()))()
      })
    }
    if (targetThreadId) {
      await this.bestEffortEndSession(`cua_${targetThreadId}`)
    }
    await this.bestEffortEndSession(DEFAULT_CUA_CURSOR_SESSION)
    await this.closeClient()
    return {
      stopped: true,
      ...(targetThreadId ? { clearedThreadId: targetThreadId } : {}),
      ...(targetTurnId ? { clearedTurnId: targetTurnId } : {})
    }
  }

  async close(): Promise<void> {
    this.closed = true
    this.sandbox.close()
    this.treeDiff.clearAll()
    this.win32Pointer.close()
    this.latestActivity = null
    await this.closeClient()
  }

  private async reviveSession(handle: ManagedCuaDriverClientHandle, sessionName: string = DEFAULT_CUA_CURSOR_SESSION): Promise<void> {
    try {
      await handle.callTool(
        { name: 'start_session', arguments: { session: sessionName } },
        { timeout: 4_000 }
      )
      await handle.callTool(
        { name: 'set_agent_cursor_enabled', arguments: { session: sessionName, enabled: false } },
        { timeout: 3_000 }
      )
    } catch { /* best-effort session revive & virtual cursor suppression */ }
  }

  private async ensureResilientClient(): Promise<CuaDriverCallClient> {
    await this.ensureClient()
    return {
      callTool: async (input, callOptions) => {
        let handle = await this.ensureClient()
        try {
          const result = await handle.callTool(input, callOptions)
          if (
            input.name !== 'start_session' &&
            input.name !== 'end_session' &&
            !callOptions?.signal?.aborted &&
            isSessionEndedToolResult(result)
          ) {
            const explicitSession =
              typeof input.arguments.session === 'string' && input.arguments.session.trim()
                ? input.arguments.session.trim()
                : DEFAULT_CUA_CURSOR_SESSION
            await this.reviveSession(handle, explicitSession)
            if (explicitSession !== DEFAULT_CUA_CURSOR_SESSION) {
              await this.reviveSession(handle, DEFAULT_CUA_CURSOR_SESSION)
            }
            this.sessionNeedsRevive = false
            return await handle.callTool(input, callOptions)
          }
          return result
        } catch (err) {
          if (callOptions?.signal?.aborted) {
            throw err
          }
          const isHardDead = HARD_TRANSPORT_DEAD_ERROR_RE.test(err instanceof Error ? err.message : String(err ?? ''))
          const isTimeoutOnSlowTool = !isHardDead && SLOW_NON_FATAL_TIMEOUT_TOOLS.has(input.name)
          if (isTimeoutOnSlowTool || !isTransportFailureError(err)) {
            throw err
          }
          // Recycle a dead/wedged cua-driver subprocess so subsequent calls never stay wedged.
          if (this.client === handle) {
            await this.closeClient()
          }
          if (!RETRYABLE_OBSERVE_TOOLS.has(input.name) || this.closed) {
            throw err
          }
          handle = await this.ensureClient()
          return await handle.callTool(input, callOptions)
        }
      }
    }
  }

  private async ensureClient(): Promise<ManagedCuaDriverClientHandle> {
    if (this.closed) throw Object.assign(new Error('CUA Driver runtime is closed.'), { code: 'cua_driver_closed' })
    if (this.client) {
      if (this.sessionNeedsRevive) {
        if (!this.reviving) {
          const target = this.client
          const revivePromise = this.reviveSession(target, DEFAULT_CUA_CURSOR_SESSION)
            .finally(() => {
              if (this.client === target) this.sessionNeedsRevive = false
              if (this.reviving === revivePromise) this.reviving = undefined
            })
          this.reviving = revivePromise
        }
        await this.reviving
      }
      if (this.client) return this.client
    }
    if (this.connecting) return this.connecting
    const cfg = this.config
    if (!cfg.enabled || cfg.state !== 'ready' || !cfg.executablePath) {
      throw Object.assign(new Error('CUA Driver is not ready.'), { code: 'cua_driver_unavailable' })
    }
    const factory = this.options.clientFactory ?? ((c) => this.spawnSdkMcpClient(c))
    const promise = factory(cfg)
      .then((handle) => {
        if (this.closed) {
          void handle.close().catch(() => undefined)
          throw Object.assign(new Error('CUA Driver runtime closed during startup.'), { code: 'cua_driver_closed' })
        }
        this.client = handle
        this.sessionNeedsRevive = false
        return handle
      })
      .finally(() => {
        if (this.connecting === promise) this.connecting = undefined
      })
    this.connecting = promise
    return promise
  }

  private async spawnSdkMcpClient(cfg: CuaDriverCapabilityConfig): Promise<ManagedCuaDriverClientHandle> {
    const executable = cfg.executablePath!
    const isMac = process.platform === 'darwin'
    const hostBundleId = this.options.hostBundleId || DEFAULT_MAC_HOST_BUNDLE_ID
    const args = buildCuaDriverMcpArgs({
      platform: process.platform,
      source: cfg.source,
      version: cfg.version,
      hostBundleId
    })
    const env: Record<string, string> = scrubbedDriverEnv()
    if (isMac && cfg.source === 'managed') {
      env.CUA_DRIVER_EMBEDDED = '1'
      env.CUA_DRIVER_HOST_BUNDLE_ID = hostBundleId
    }
    const transport = new StdioClientTransport({
      command: executable,
      args,
      env
    })
    const client = new Client({ name: 'railwise-cua-driver', version: '0.7.0' }, { capabilities: {} })
    const handle: ManagedCuaDriverClientHandle = {
      callTool: (input, options) => client.callTool(input, undefined, options),
      close: async () => {
        try { await client.close() } catch { /* ignore */ }
      }
    }
    transport.onclose = () => {
      if (this.client === handle) this.client = undefined
    }
    transport.onerror = () => {
      if (this.client === handle) this.client = undefined
    }
    await client.connect(transport)
    // Explicitly disable cua-driver's native fake cursor overlay so it NEVER
    // duplicates or lingers alongside RailWise's real-mouse foreground HUD pill.
    await this.reviveSession(handle, DEFAULT_CUA_CURSOR_SESSION)
    return handle
  }

  private async bestEffortEndSession(session: string): Promise<void> {
    const activeClient = this.client
    if (!activeClient) return
    try {
      await activeClient.callTool(
        { name: 'set_agent_cursor_enabled', arguments: { session, enabled: false } },
        { timeout: 1_500 }
      )
    } catch { /* best-effort cursor hide */ }
    try {
      await activeClient.callTool({ name: 'end_session', arguments: { session } }, { timeout: 2_000 })
    } catch { /* best-effort cleanup */ }
  }

  private async closeClient(): Promise<void> {
    const active = this.client
    this.client = undefined
    this.sessionNeedsRevive = false
    if (active) {
      await active.close().catch(() => undefined)
    }
  }
}

export function supportsLegacyMcpFlag(source: 'managed' | 'system' | undefined, version: string | undefined): boolean {
  if (source === 'managed') return true
  if (!version) return false
  const match = version.match(/^(\d+)\.(\d+)\.(\d+)/)
  if (!match) return false
  const major = Number(match[1])
  const minor = Number(match[2])
  return major > 0 || minor >= 80
}

export function buildCuaDriverMcpArgs(input: {
  platform: NodeJS.Platform | string
  source?: 'managed' | 'system'
  version?: string
  hostBundleId: string
}): string[] {
  const isMac = input.platform === 'darwin'
  if (isMac && input.source === 'managed') {
    return ['mcp', '--direct', '--embedded', '--host-bundle-id', input.hostBundleId]
  }
  if (!isMac && supportsLegacyMcpFlag(input.source, input.version)) {
    return ['mcp', '--legacy-mcp']
  }
  return ['mcp']
}

function scrubbedDriverEnv(): Record<string, string> {
  const allowed = new Set([
    'PATH', 'Path', 'HOME', 'USERPROFILE', 'TEMP', 'TMP', 'TMPDIR',
    'SYSTEMROOT', 'SystemRoot', 'COMSPEC', 'ComSpec', 'WINDIR', 'windir',
    'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'LANG', 'LC_ALL', 'LC_CTYPE',
    'DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'XDG_SESSION_TYPE'
  ])
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && allowed.has(key)) out[key] = value
  }
  return out
}

function fingerprintConfig(config: CuaDriverCapabilityConfig): string {
  return createHash('sha256')
    .update(JSON.stringify({
      enabled: config.enabled,
      source: config.source,
      executablePath: config.executablePath,
      executableHash: config.executableHash,
      version: config.version,
      executionMode: config.executionMode,
      deliveryPreference: config.deliveryPreference,
      showVisualOverlay: config.showVisualOverlay,
      blockedAppIds: config.blockedAppIds,
      appGrants: config.appGrants,
      revision: config.revision
    }))
    .digest('hex')
}
