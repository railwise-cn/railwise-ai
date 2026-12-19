import { createHash } from 'node:crypto'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import JSZip from 'jszip'
import { BrowserCapabilityConfig, BrowserExecutionScope } from '../../../kun/src/contracts/browser-skill.js'
import { browserEnvironment, compatibleBrowserProtocol, compatibleBrowserProtocolPair, object, parseBrowserProtocolVersion, parseBrowserStatus, runBrowserCommand, type BrowserCommandRunner } from '../../../kun/src/services/browser-skill-cli.js'
import type { BrowserSkillConfigureRequest, ManagedBrowserSkillResult, ManagedBrowserSkillStatus } from '../../shared/managed-browser-skill'
import { atomicWriteFile, runSerialized } from './durable-file'
import { downloadManagedDependency, managedDependency, type ManagedDependency } from './managed-dependency-download'
import { processIdentityAsync, type ProcessIdentityProbeOptions } from '../../../kun/src/services/process-identity.js'
import type { ProcessIdentity } from '../../../kun/src/contracts/execution.js'

const executeFile = promisify(execFile)
export const BROWSER_SKILL_VERSION = '0.7.1'
export const BROWSER_EXTENSION_URLS = {
  chrome: 'https://chromewebstore.google.com/detail/browserskill/hhcmgoofomhgciiibhipgmgkgnoenaoi',
  edge: 'https://microsoftedge.microsoft.com/addons/detail/browserskill/emacgiaaaiojkkpkddmmdfhmokgmnikg'
} as const

/**
 * Opens the official Chrome Web Store or Microsoft Edge Add-ons store directly
 * in the matching target browser instead of the OS default browser (which may be
 * a non-Edge browser like ego lite / Safari where Edge Add-ons disables Install).
 */
export async function openBrowserExtensionStore(
  browser: 'chrome' | 'edge',
  options?: {
    platform?: NodeJS.Platform
    env?: NodeJS.ProcessEnv
    exists?: (path: string) => boolean
    openExternal?: (url: string) => Promise<void>
    exec?: (command: string, args: string[]) => Promise<void>
  }
): Promise<{ openedInTargetBrowser: boolean; url: string }> {
  const url = BROWSER_EXTENSION_URLS[browser]
  const platform = options?.platform ?? process.platform
  const env = options?.env ?? process.env
  const pathExists = options?.exists ?? existsSync
  const launch = options?.exec ?? (async (command: string, args: string[]) => {
    if (platform === 'win32') {
      await new Promise<void>((resolveSpawn, rejectSpawn) => {
        const child = spawn(command, args, { detached: true, stdio: 'ignore', shell: false })
        child.once('error', rejectSpawn)
        child.once('spawn', () => { child.unref(); resolveSpawn() })
      })
      return
    }
    await executeFile(command, args, { shell: false, timeout: 8_000 })
  })

  if (platform === 'darwin') {
    const home = env.HOME || homedir()
    const target = browser === 'edge'
      ? { bundleId: 'com.microsoft.edgemac', appPaths: ['/Applications/Microsoft Edge.app', join(home, 'Applications/Microsoft Edge.app')] }
      : { bundleId: 'com.google.Chrome', appPaths: ['/Applications/Google Chrome.app', join(home, 'Applications/Google Chrome.app')] }
    if (target.appPaths.some(candidate => pathExists(candidate))) {
      try {
        await launch('/usr/bin/open', ['-b', target.bundleId, url])
        return { openedInTargetBrowser: true, url }
      } catch { /* fall back to default browser below */ }
    }
  } else if (platform === 'win32') {
    const programFiles = env.ProgramFiles || 'C:\\Program Files'
    const programFilesX86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
    const localAppData = env.LOCALAPPDATA || ''
    const candidates = browser === 'edge'
      ? [
          `${programFilesX86}\\Microsoft\\Edge\\Application\\msedge.exe`,
          `${programFiles}\\Microsoft\\Edge\\Application\\msedge.exe`,
          ...(localAppData ? [`${localAppData}\\Microsoft\\Edge\\Application\\msedge.exe`] : [])
        ]
      : [
          `${programFiles}\\Google\\Chrome\\Application\\chrome.exe`,
          `${programFilesX86}\\Google\\Chrome\\Application\\chrome.exe`,
          ...(localAppData ? [`${localAppData}\\Google\\Chrome\\Application\\chrome.exe`] : [])
        ]
    const exe = candidates.find(candidate => pathExists(candidate))
    if (exe) {
      try {
        await launch(exe, [url])
        return { openedInTargetBrowser: true, url }
      } catch { /* fall back to default browser below */ }
    }
  }

  if (options?.openExternal) {
    await options.openExternal(url)
  } else {
    const { shell } = await import('electron')
    await shell.openExternal(url)
  }
  return { openedInTargetBrowser: false, url }
}

function isStaleProtocol1DaemonForV07(cliVersion: string | undefined, daemonProtocol: string | undefined, connectedBrowsers: number): boolean {
  if (connectedBrowsers > 0) return false
  const cli = /^(\d+)\.(\d+)/.exec(cliVersion ?? '')
  const cliNeedsV2 = Boolean(cli && (Number(cli[1]) > 0 || Number(cli[2]) >= 7))
  if (!cliNeedsV2) return false
  const proto = parseBrowserProtocolVersion(daemonProtocol)
  return Boolean(proto && proto.major < 2)
}

function isStaleInstalledCliForV07(cliVersion: string | undefined, daemonProtocol: string | undefined, connectedBrowsers: number): boolean {
  if (connectedBrowsers > 0) return false
  const cli = /^(\d+)\.(\d+)/.exec(cliVersion ?? '')
  const cliIsLegacy = Boolean(cli && Number(cli[1]) === 0 && Number(cli[2]) < 7)
  if (!cliIsLegacy) return false
  const proto = parseBrowserProtocolVersion(daemonProtocol)
  return Boolean(proto && proto.major < 2)
}
type Dependencies = {
  root?: string
  homeDirectory?: string
  target?: { platform: string; arch: string }
  run?: BrowserCommandRunner
  download?: (asset: ManagedDependency) => Promise<Buffer>
  start?: (path: string, args: string[], env: NodeJS.ProcessEnv) => ChildProcess
  identity?: (pid: number, options?: ProcessIdentityProbeOptions) => ProcessIdentity | null | Promise<ProcessIdentity | null>
  signal?: (pid: number, signal: NodeJS.Signals) => void
  version?: (path: string) => Promise<string>
  wait?: () => Promise<void>
  asset?: ManagedDependency
}
const digest = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
type DaemonOwnership = ProcessIdentity & { executablePath: string; executableHash: string; homeDirectory: string }

/** Main owns installation and the daemon it starts. Existing shared daemons remain externally owned. */
export class ManagedBrowserSkillService {
  private readonly root: string
  private readonly homeDirectory: string
  private readonly target: { platform: string; arch: string }
  private readonly run: BrowserCommandRunner
  private readonly download: (asset: ManagedDependency) => Promise<Buffer>
  private readonly start: NonNullable<Dependencies['start']>
  private readonly version: NonNullable<Dependencies['version']>
  private readonly wait: () => Promise<void>
  private readonly asset?: ManagedDependency
  private readonly identity: NonNullable<Dependencies['identity']>
  private readonly signal: NonNullable<Dependencies['signal']>
  private ownedDaemon?: DaemonOwnership
  private daemonChild?: ChildProcess
  private connection?: Promise<ManagedBrowserSkillResult>
  private disposal?: Promise<void>
  private disposed = false

  constructor(deps: Dependencies = {}) {
    this.root = resolve(deps.root ?? join(process.env.WORKWISE_TOOLS_ROOT || join(homedir(), '.workwise', 'tools'), 'browser-skill'))
    this.homeDirectory = resolve(deps.homeDirectory ?? process.env.BSK_HOME ?? join(homedir(), '.bsk'))
    this.target = deps.target ?? { platform: process.platform, arch: process.arch }
    this.run = deps.run ?? runBrowserCommand
    this.download = deps.download ?? downloadManagedDependency
    this.start = deps.start ?? ((path, args, env) => spawn(path, args, { env, shell: false, windowsHide: true, detached: true, stdio: 'ignore' }))
    this.identity = deps.identity ?? processIdentityAsync
    this.signal = deps.signal ?? ((pid, signal) => { process.kill(pid, signal) })
    this.version = deps.version ?? (async path => String((await executeFile(path, ['--version'], { shell: false, windowsHide: true, timeout: 10_000, maxBuffer: 64 * 1024 })).stdout).trim())
    this.wait = deps.wait ?? (() => new Promise(resolveWait => setTimeout(resolveWait, 500)))
    this.asset = deps.asset
  }

  private path(): string { return join(this.root, 'connection.json') }
  private ownershipPath(): string { return join(this.root, 'owned-daemon.json') }

  private async readIdentity(pid: number, options?: ProcessIdentityProbeOptions): Promise<ProcessIdentity | null> {
    try {
      const identity = await this.identity(pid, options)
      return identity?.pid === pid && typeof identity.fingerprint === 'string' && identity.fingerprint &&
        !identity.fingerprint.startsWith('unverified:') ? identity : null
    } catch { return null }
  }

  private async verifiedOwner(config: BrowserCapabilityConfig, candidate: unknown, expectedPid?: number): Promise<DaemonOwnership | undefined> {
    const value = object(candidate)
    if (!Number.isSafeInteger(value.pid) || Number(value.pid) < 1 || typeof value.fingerprint !== 'string' ||
      value.fingerprint.startsWith('unverified:') || expectedPid !== undefined && value.pid !== expectedPid ||
      value.executablePath !== config.executablePath || value.executableHash !== config.executableHash ||
      value.homeDirectory !== (config.homeDirectory ?? this.homeDirectory) || value.homeDirectory !== this.homeDirectory ||
      typeof value.executablePath !== 'string' || typeof value.executableHash !== 'string') return undefined
    const current = await this.readIdentity(Number(value.pid))
    if (!current || current.pid !== value.pid || current.fingerprint !== value.fingerprint) return undefined
    try {
      if (digest(await readFile(value.executablePath)) !== value.executableHash) return undefined
    } catch { return undefined }
    return { ...current, executablePath: value.executablePath, executableHash: value.executableHash, homeDirectory: this.homeDirectory }
  }

  private async restoreOwnership(config: BrowserCapabilityConfig, pid: number): Promise<void> {
    if (this.disposed) return
    let saved: unknown
    try { saved = JSON.parse(await readFile(this.ownershipPath(), 'utf8')) } catch { return }
    const owned = await this.verifiedOwner(config, saved, pid)
    if (!this.disposed) this.ownedDaemon = owned
  }

  async configuration(): Promise<BrowserCapabilityConfig> {
    try { return BrowserCapabilityConfig.parse(JSON.parse(await readFile(this.path(), 'utf8'))) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return BrowserCapabilityConfig.parse({ homeDirectory: this.homeDirectory })
    }
  }

  private async save(config: BrowserCapabilityConfig): Promise<void> {
    await mkdir(this.root, { recursive: true })
    await atomicWriteFile(this.path(), JSON.stringify(config, null, 2) + '\n')
  }

  async install(): Promise<ManagedBrowserSkillResult> {
    return runSerialized(`browser-install:${this.root}`, async () => {
      const config = await this.configuration()
      if (config.version === BROWSER_SKILL_VERSION && config.executablePath && config.executableHash) {
        try {
          if (digest(await readFile(config.executablePath)) === config.executableHash) return this.diagnose()
        } catch { /* A missing managed binary can be restored from the fixed archive. */ }
      }
      const target = `${this.target.platform}-${this.target.arch}`
      if (!['darwin-arm64', 'darwin-x64', 'win32-x64'].includes(target)) {
        return { ok: false, status: { ...config, state: 'unsupported', code: 'browser_platform_unsupported', message: '当前固定版本支持 Windows x64 与 macOS Apple Silicon/Intel。' } }
      }
      const asset = this.asset ?? managedDependency(`browser-skill-${target}`)
      await mkdir(this.root, { recursive: true })
      const staged = await mkdtemp(join(this.root, '.install-'))
      try {
        const [archive, license] = await Promise.all([this.download(asset), this.download(managedDependency('browser-skill-license'))])
        if (digest(archive) !== asset.sha256 || archive.length !== asset.size) throw new Error('browser_archive_mismatch')
        const executable = this.target.platform === 'win32' ? 'bsk.exe' : 'bsk'
        await extractBrowserExecutable(archive, asset.name, staged, executable)
        const path = join(staged, executable)
        if (this.target.platform !== 'win32') await chmod(path, 0o755)
        if (!new RegExp(`\\b${BROWSER_SKILL_VERSION.replaceAll('.', '\\.')}\\b`).test(await this.version(path))) throw new Error('browser_version_mismatch')
        await writeFile(join(staged, 'LICENSE'), license, { mode: 0o600 })
        const destination = join(this.root, 'versions', asset.sha256)
        await mkdir(join(this.root, 'versions'), { recursive: true })
        try { await rename(staged, destination) }
        catch (error) {
          if (!['EEXIST', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
          if (digest(await readFile(join(destination, executable))) !== digest(await readFile(path))) throw new Error('browser_existing_installation_changed')
        }
        await runSerialized(`browser-config:${this.root}`, async () => {
          const current = await this.configuration()
          await this.save({ ...current, executablePath: join(destination, executable), executableHash: digest(await readFile(join(destination, executable))),
            homeDirectory: this.homeDirectory, version: BROWSER_SKILL_VERSION, state: 'daemon_stopped', revision: current.revision + 1 })
        })
        return this.diagnose()
      } catch (error) {
        return { ok: false, status: { ...config, state: 'error', code: 'browser_install_failed', message: error instanceof Error ? error.message : 'BrowserSkill 安装失败。' } }
      } finally { await rm(staged, { recursive: true, force: true }) }
    })
  }

  async diagnose(): Promise<ManagedBrowserSkillResult> {
    return runSerialized(`browser-config:${this.root}`, async () => {
      const config = await this.configuration()
      let next: ManagedBrowserSkillStatus = { ...config, checkedAt: new Date().toISOString(), ownedDaemon: Boolean(this.ownedDaemon), code: undefined, message: undefined }
      if (!config.executablePath || !config.executableHash) return { ok: true, status: { ...next, state: 'not_installed' } }
      try {
        const response = await this.run(config, ['status'])
        if (!response.ok) {
          const body = object(response.output)
          const rawMessage = typeof body.message === 'string' ? body.message : ''
          const absent = rawMessage.includes('automatic daemon startup is disabled (BSK_AUTO_START=0)')
          const daemonProtocolIncompatible = /daemon protocol\s+\d+\.\d+\s+is incompatible with CLI/i.test(rawMessage)
          next = {
            ...next,
            state: absent ? 'daemon_stopped' : daemonProtocolIncompatible ? 'protocol_mismatch' : 'error',
            code: absent ? 'browser_daemon_stopped' : daemonProtocolIncompatible ? 'browser_daemon_protocol_outdated' : response.code ?? 'browser_diagnosis_failed',
            message: absent
              ? '浏览器服务尚未启动，请点击连接浏览器。'
              : daemonProtocolIncompatible
                ? `后台浏览器服务仍运行旧协议，与新版 CLI（${config.version ?? BROWSER_SKILL_VERSION} / 协议 2.x）不兼容。请点击「连接浏览器服务」自动重启升级。`
                : '无法核验浏览器连接，请检查诊断后重试。'
          }
        } else {
          const status = parseBrowserStatus(response.output)
          await this.restoreOwnership(config, status.pid)
          const selected = status.browsers.find(browser => browser.id === config.browserInstanceId)
          const connectedCount = status.browsers.filter(browser => browser.connected).length
          const staleDaemon = isStaleProtocol1DaemonForV07(config.version, status.protocolVersion, connectedCount)
          const staleInstalledCli = isStaleInstalledCliForV07(config.version, status.protocolVersion, connectedCount)
          const state = !compatibleBrowserProtocol(status.protocolVersion) || staleDaemon || staleInstalledCli ? 'protocol_mismatch'
            : connectedCount === 0 ? 'needs_extension'
              : !selected?.connected ? 'needs_browser_selection'
                : !compatibleBrowserProtocolPair(status.protocolVersion, selected.protocolVersion) ? 'protocol_mismatch' : 'ready'
          next = { ...next, ownedDaemon: Boolean(this.ownedDaemon), daemonProtocolVersion: status.protocolVersion, browsers: status.browsers, state,
            ...(staleDaemon ? { code: 'browser_daemon_protocol_outdated',
              message: `后台浏览器服务仍运行旧协议（${status.daemonVersion ?? '旧版'} / 协议 ${status.protocolVersion}），无法连接新版 Chrome/Edge 扩展（协议 2.x）。请点击「连接浏览器服务」自动重启升级。` }
              : staleInstalledCli ? { code: 'browser_cli_upgrade_required',
                message: `当前已安装的 BrowserSkill CLI（${config.version ?? '旧版'} / 协议 ${status.protocolVersion}）已过旧，无法连接 Chrome/Edge 商店新版扩展（协议 2.x）。请先点击「安装 CLI 与配套技能」升级到 ${BROWSER_SKILL_VERSION}，再点击「连接浏览器服务」。` } : {}) }
        }
      } catch (error) { next = { ...next, state: 'error', code: 'browser_diagnosis_failed', message: error instanceof Error ? error.message : '浏览器诊断失败。' } }
      const { ownedDaemon: _owned, ...persisted } = next
      await this.save(BrowserCapabilityConfig.parse(persisted))
      return { ok: next.state !== 'error' && next.state !== 'protocol_mismatch', status: next }
    })
  }

  async configure(request: BrowserSkillConfigureRequest): Promise<ManagedBrowserSkillResult> {
    await runSerialized(`browser-config:${this.root}`, async () => {
      const current = await this.configuration()
      if (request.expectedRevision !== current.revision) throw new Error('browser_configuration_conflict')
      if (request.browserInstanceId) BrowserExecutionScope.parse({ browserInstanceId: request.browserInstanceId, origins: request.origins, interaction: request.interaction, revision: current.revision })
      const next = BrowserCapabilityConfig.parse({ ...current, enabled: request.enabled, browserInstanceId: request.browserInstanceId,
        origins: request.origins, interaction: request.interaction, revision: current.revision + 1 })
      await this.save(next)
    })
    return this.diagnose()
  }

  connect(): Promise<ManagedBrowserSkillResult> {
    if (this.disposed) return Promise.reject(new Error('browser_service_disposed'))
    if (this.connection) return this.connection
    const connection = this.connectOnce().finally(() => { if (this.connection === connection) this.connection = undefined })
    this.connection = connection
    return connection
  }

  private async connectOnce(): Promise<ManagedBrowserSkillResult> {
    let result = await this.diagnose()
    if (this.disposed) return result
    // If an idle legacy bsk 0.5.0 (protocol 1.x) daemon is still occupying port 52800
    // after upgrading the CLI to 0.7.1, stop it cleanly so the new protocol 2.1 daemon
    // can start and accept Chrome/Edge store extensions immediately.
    if (result.status.state === 'protocol_mismatch' && result.status.code === 'browser_daemon_protocol_outdated') {
      try {
        await this.run(result.status, ['daemon', 'stop'])
      } catch { /* best-effort legacy daemon stop */ }
      this.ownedDaemon = undefined
      this.daemonChild = undefined
      for (let attempt = 0; attempt < 6; attempt += 1) {
        if (this.disposed) return result
        await this.wait()
        result = await this.diagnose()
        if (result.status.state === 'daemon_stopped') break
      }
    }
    if (this.disposed || result.status.state !== 'daemon_stopped') return result
    if (!this.ownedDaemon) {
      const config = result.status
      // Diagnose verified the fixed executable before this explicit launch.
      if (!config.executablePath || digest(await readFile(config.executablePath)) !== config.executableHash) throw new Error('browser_executable_changed')
      if (this.disposed) return result
      const child = this.start(config.executablePath, ['daemon', 'start', '--foreground', '--session-idle', '30m'], browserEnvironment(config.homeDirectory))
      this.daemonChild = child
      child.stdout?.resume()
      child.stderr?.resume()
      const clear = (): void => {
        if (this.daemonChild === child) { this.daemonChild = undefined; this.ownedDaemon = undefined }
      }
      child.once('close', clear)
      child.once('error', clear)
      // The Windows birth query may cold-start PowerShell. Await it without
      // blocking Main, and share one bounded budget across the existing retry.
      const deadline = Date.now() + 10_000
      const liveChild = (): boolean => this.daemonChild === child && child.exitCode === null && child.signalCode === null
      const identify = async (): Promise<ProcessIdentity | null> => {
        const timeoutMs = deadline - Date.now()
        if (!child.pid || timeoutMs <= 0 || !liveChild()) return null
        const identity = await this.readIdentity(child.pid, { timeoutMs })
        return Date.now() <= deadline && liveChild() ? identity : null
      }
      let identity = await identify()
      if (!identity && !this.disposed && liveChild() && Date.now() < deadline) {
        await this.wait()
        identity = await identify()
      }
      if (!identity || identity.pid !== child.pid || !identity.fingerprint || identity.fingerprint.startsWith('unverified:') || !liveChild()) {
        child.unref()
        throw new Error('browser_daemon_identity_unverified')
      }
      const ownership = { ...identity, executablePath: config.executablePath, executableHash: config.executableHash!, homeDirectory: this.homeDirectory }
      this.ownedDaemon = ownership
      await atomicWriteFile(this.ownershipPath(), JSON.stringify(ownership, null, 2) + '\n')
    }
    if (this.disposed) return result
    for (let attempt = 0; attempt < 10; attempt += 1) {
      if (this.disposed) break
      await this.wait()
      result = await this.diagnose()
      if (result.status.state !== 'daemon_stopped') return result
      if (!this.ownedDaemon) break
    }
    return result
  }

  dispose(options: { preserveDaemon?: boolean } = {}): Promise<void> {
    if (this.disposal) return this.disposal
    this.disposed = true
    this.disposal = (async () => {
      await this.connection?.catch(() => undefined)
      const child = this.daemonChild
      const owned = this.ownedDaemon
      this.daemonChild = undefined
      this.ownedDaemon = undefined
      try {
        if (options.preserveDaemon || !owned) return
        const config = await this.configuration()
        if (!await this.verifiedOwner(config, owned)) return
        // Verify the birth fingerprint again immediately before signalling a
        // PID that may have been recycled during the executable read.
        const current = await this.readIdentity(owned.pid)
        if (current?.pid !== owned.pid || current.fingerprint !== owned.fingerprint) return
        if (child?.pid === owned.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
        else this.signal(owned.pid, 'SIGTERM')
      } finally {
        child?.stdin?.destroy()
        child?.stdout?.destroy()
        child?.stderr?.destroy()
        child?.unref()
      }
    })()
    return this.disposal
  }
}

async function extractBrowserExecutable(bytes: Buffer, archiveName: string, target: string, executable: string): Promise<void> {
  if (archiveName.endsWith('.zip')) {
    const zip = await JSZip.loadAsync(bytes, { checkCRC32: true })
    const matches = Object.values(zip.files).filter(entry => !entry.dir && basename(entry.name) === executable)
    if (matches.length !== 1 || (Number(matches[0].unixPermissions ?? 0) & 0o170000) === 0o120000) throw new Error('browser_archive_invalid')
    const content = await matches[0].async('nodebuffer')
    if (!content.length || content.length > 128 * 1024 * 1024) throw new Error('browser_executable_size_invalid')
    await writeFile(join(target, executable), content, { mode: 0o600 })
    return
  }
  const archive = join(target, archiveName)
  await writeFile(archive, bytes, { mode: 0o600 })
  const listing = await executeFile('tar', ['-tzf', archive], { timeout: 10_000, maxBuffer: 1024 * 1024 })
  const members = String(listing.stdout).trim().split('\n')
  const names = members.filter(name => basename(name) === executable)
  if (names.length !== 1 || members.some(name => name.startsWith('/') || name.split('/').includes('..'))) throw new Error('browser_archive_invalid')
  const result = await executeFile('tar', ['-xOzf', archive, names[0]], { encoding: 'buffer', timeout: 10_000, maxBuffer: 128 * 1024 * 1024 })
  await writeFile(join(target, executable), result.stdout, { mode: 0o700 })
  await rm(archive)
}

let service: ManagedBrowserSkillService | undefined
export function getManagedBrowserSkillService(): ManagedBrowserSkillService {
  service ??= new ManagedBrowserSkillService()
  return service
}
