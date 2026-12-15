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
  private latestActivity: CuaActivitySnapshot | null = null
  private readonly sandbox = new CuaCodeSandboxManager()
  private readonly treeDiff = new CuaTreeDiffEngine()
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

  provider(): CapabilityToolProvider {
    if (this.currentProvider) return this.currentProvider
    this.currentProvider = buildCuaDriverToolProvider({
      config: () => this.config,
      dataDir: this.options.dataDir,
      getClient: () => this.ensureClient(),
      sandbox: this.sandbox,
      treeDiff: this.treeDiff,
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
    if (this.latestActivity?.threadId === threadId) {
      const idleSnapshot: CuaActivitySnapshot = {
        sessionId: this.latestActivity.sessionId,
        threadId,
        turnId: this.latestActivity.turnId,
        phase: 'idle',
        updatedAt: (this.options.nowIso ?? (() => new Date().toISOString()))()
      }
      this.latestActivity = null
      this.options.onActivity?.(idleSnapshot)
    }
    await this.bestEffortEndSession(`cua_${threadId}`)
    await this.bestEffortEndSession(DEFAULT_CUA_CURSOR_SESSION)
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
    this.latestActivity = null
    await this.closeClient()
  }

  private async ensureClient(): Promise<ManagedCuaDriverClientHandle> {
    if (this.closed) throw Object.assign(new Error('CUA Driver runtime is closed.'), { code: 'cua_driver_closed' })
    if (this.client) return this.client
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
    const args = isMac && cfg.source === 'managed'
      ? ['mcp', '--direct', '--embedded', '--host-bundle-id', hostBundleId]
      : ['mcp']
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
    const client = new Client({ name: 'railwise-cua-driver', version: '0.6.3' }, { capabilities: {} })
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
    // Activate cua-driver's native animated virtual cursor overlay with the
    // "RailWise AI" session badge so the user always sees smooth pointer glide & clicks.
    try {
      await client.callTool(
        {
          name: 'start_session',
          arguments: {
            session: DEFAULT_CUA_CURSOR_SESSION,
            cursor_badge: { show_session_label: true },
            cursor_motion: {
              style: 'signature_arc',
              timing: 'steady',
              idle_hide_ms: 15_000,
              effects: { glow: 'on', ripple: 'on', squish: 'on', trail: 'on' }
            }
          }
        },
        undefined,
        { timeout: 4_000 }
      )
      await client.callTool(
        {
          name: 'set_agent_cursor_enabled',
          arguments: {
            session: DEFAULT_CUA_CURSOR_SESSION,
            enabled: cfg.showVisualOverlay !== false
          }
        },
        undefined,
        { timeout: 3_000 }
      )
    } catch { /* best-effort virtual cursor initialization */ }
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
    if (active) {
      await active.close().catch(() => undefined)
    }
  }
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
