import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import JSZip from 'jszip'
import {
  CuaAppGrantSchema,
  CuaDriverCapabilityConfig,
  normalizeCuaAppId
} from '../../../kun/src/contracts/cua-driver.js'
import type {
  CuaDriverConfigureRequest,
  CuaDriverPermissionPane,
  CuaDriverRevokeAppGrantRequest,
  CuaDriverUpsertAppGrantRequest,
  CuaOsPermissionStatus,
  ManagedCuaDriverResult,
  ManagedCuaDriverStatus,
  SystemCuaDriverInstallation
} from '../../shared/managed-cua-driver'
import { atomicWriteFile, runSerialized } from './durable-file'
import { downloadManagedDependency, managedDependency, type ManagedDependency } from './managed-dependency-download'

const executeFile = promisify(execFile)

export const CUA_DRIVER_VERSION = '0.76.1'
const MAX_EXTRACTED_BINARY_BYTES = 180 * 1024 * 1024

type Dependencies = {
  root?: string
  target?: { platform: string; arch: string }
  download?: (asset: ManagedDependency) => Promise<Buffer>
  version?: (path: string) => Promise<string>
  checkPermissions?: (prompt: boolean) => Promise<CuaOsPermissionStatus>
  openPermissionPane?: (pane: CuaDriverPermissionPane) => Promise<void>
  detectSystem?: () => Promise<SystemCuaDriverInstallation>
  resolveIcon?: (executablePath: string) => Promise<string | null>
  asset?: ManagedDependency
  nowIso?: () => string
}

const digest = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

/**
 * Main-process owner for CUA Driver binary installation, integrity verification,
 * system `CuaDriver.app` auto-detection, macOS/Windows OS permission probes,
 * per-application persistent grants, and native app icon lookup.
 */
export class ManagedCuaDriverService {
  private readonly root: string
  private readonly target: { platform: string; arch: string }
  private readonly download: (asset: ManagedDependency) => Promise<Buffer>
  private readonly version: NonNullable<Dependencies['version']>
  private readonly checkPermissionsImpl: NonNullable<Dependencies['checkPermissions']>
  private readonly openPermissionPaneImpl: NonNullable<Dependencies['openPermissionPane']>
  private readonly detectSystemImpl: NonNullable<Dependencies['detectSystem']>
  private readonly resolveIconImpl: NonNullable<Dependencies['resolveIcon']>
  private readonly asset?: ManagedDependency
  private readonly nowIso: () => string
  private readonly iconCache = new Map<string, string | null>()

  constructor(deps: Dependencies = {}) {
    this.root = resolve(deps.root ?? join(process.env.WORKWISE_TOOLS_ROOT || join(homedir(), '.workwise', 'tools'), 'cua-driver'))
    this.target = deps.target ?? { platform: process.platform, arch: process.arch }
    this.download = deps.download ?? downloadManagedDependency
    this.version = deps.version ?? (async (path) =>
      String((await executeFile(path, ['--version'], { shell: false, windowsHide: true, timeout: 10_000, maxBuffer: 64 * 1024 })).stdout).trim()
    )
    this.checkPermissionsImpl = deps.checkPermissions ?? ((prompt) => defaultCheckOsPermissions(this.target.platform, prompt))
    this.openPermissionPaneImpl = deps.openPermissionPane ?? ((pane) => defaultOpenPermissionPane(this.target.platform, pane))
    this.detectSystemImpl = deps.detectSystem ?? (() => defaultDetectSystemInstallation(this.target.platform, this.version))
    this.resolveIconImpl = deps.resolveIcon ?? defaultResolveAppIcon
    this.asset = deps.asset
    this.nowIso = deps.nowIso ?? (() => new Date().toISOString())
  }

  private configPath(): string {
    return join(this.root, 'connection.json')
  }

  async configuration(): Promise<CuaDriverCapabilityConfig> {
    try {
      return CuaDriverCapabilityConfig.parse(JSON.parse(await readFile(this.configPath(), 'utf8')))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return CuaDriverCapabilityConfig.parse({})
    }
  }

  private async save(config: CuaDriverCapabilityConfig): Promise<void> {
    await mkdir(this.root, { recursive: true })
    await atomicWriteFile(this.configPath(), JSON.stringify(config, null, 2) + '\n')
  }

  async checkPermissions(prompt = false): Promise<CuaOsPermissionStatus> {
    return this.checkPermissionsImpl(prompt)
  }

  async openPermissionSettings(pane: CuaDriverPermissionPane): Promise<void> {
    await this.openPermissionPaneImpl(pane)
  }

  async resolveAppIcons(paths: readonly string[]): Promise<Record<string, string | null>> {
    const out: Record<string, string | null> = {}
    for (const raw of paths.slice(0, 64)) {
      const cleaned = raw.trim()
      if (!cleaned) continue
      if (this.iconCache.has(cleaned)) {
        out[cleaned] = this.iconCache.get(cleaned) ?? null
        continue
      }
      const icon = await this.resolveIconImpl(cleaned).catch(() => null)
      this.iconCache.set(cleaned, icon)
      out[cleaned] = icon
    }
    return out
  }

  async install(): Promise<ManagedCuaDriverResult> {
    return runSerialized(`cua-install:${this.root}`, async () => {
      const config = await this.configuration()
      if (config.source === 'managed' && config.version === CUA_DRIVER_VERSION && config.executablePath && config.executableHash) {
        try {
          if (digest(await readFile(config.executablePath)) === config.executableHash) {
            return this.diagnose()
          }
        } catch { /* Missing binary can be re-installed from verified archive. */ }
      }

      const assetId = this.managedAssetId()
      if (!assetId) {
        const [permissions, systemInstallation] = await Promise.all([
          this.checkPermissionsImpl(false),
          this.detectSystemImpl()
        ])
        return {
          ok: false,
          status: {
            ...config,
            state: 'unsupported',
            code: 'cua_platform_unsupported',
            message: '当前固定版本支持 macOS（Apple Silicon / Intel）与 Windows x64。',
            permissions,
            systemInstallation
          }
        }
      }

      const asset = this.asset ?? managedDependency(assetId)
      await mkdir(this.root, { recursive: true })
      const staged = await mkdtemp(join(this.root, '.install-'))
      try {
        const [archive, license] = await Promise.all([
          this.download(asset),
          this.download(managedDependency('cua-driver-license'))
        ])
        if (digest(archive) !== asset.sha256 || archive.length !== asset.size) {
          throw new Error('cua_archive_mismatch')
        }
        const executable = this.target.platform === 'win32' ? 'cua-driver.exe' : 'cua-driver'
        await extractCuaExecutable(archive, asset.name, staged, executable)
        const stagedBin = join(staged, executable)
        if (this.target.platform !== 'win32') await chmod(stagedBin, 0o755)
        const reportedVersion = await this.version(stagedBin)
        if (!new RegExp(`\\b${CUA_DRIVER_VERSION.replaceAll('.', '\\.')}\\b`).test(reportedVersion)) {
          throw new Error('cua_version_mismatch')
        }
        await writeFile(join(staged, 'LICENSE.md'), license, { mode: 0o600 })
        const destination = join(this.root, 'versions', asset.sha256)
        await mkdir(join(this.root, 'versions'), { recursive: true })
        try {
          await rename(staged, destination)
        } catch (error) {
          if (!['EEXIST', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
          if (digest(await readFile(join(destination, executable))) !== digest(await readFile(stagedBin))) {
            throw new Error('cua_existing_installation_changed')
          }
        }
        const finalBin = join(destination, executable)
        const finalHash = digest(await readFile(finalBin))
        await runSerialized(`cua-config:${this.root}`, async () => {
          const current = await this.configuration()
          await this.save(CuaDriverCapabilityConfig.parse({
            ...current,
            source: 'managed',
            executablePath: finalBin,
            executableHash: finalHash,
            version: CUA_DRIVER_VERSION,
            revision: current.revision + 1
          }))
        })
        return this.diagnose()
      } catch (error) {
        const [permissions, systemInstallation] = await Promise.all([
          this.checkPermissionsImpl(false),
          this.detectSystemImpl()
        ])
        return {
          ok: false,
          status: {
            ...config,
            state: 'error',
            code: 'cua_install_failed',
            message: error instanceof Error ? error.message : 'CUA Driver 安装失败。',
            permissions,
            systemInstallation
          }
        }
      } finally {
        await rm(staged, { recursive: true, force: true })
      }
    })
  }

  async diagnose(): Promise<ManagedCuaDriverResult> {
    return runSerialized(`cua-config:${this.root}`, async () => {
      const config = await this.configuration()
      const [permissions, systemInstallation] = await Promise.all([
        this.checkPermissionsImpl(false),
        this.detectSystemImpl()
      ])
      const checkedAt = this.nowIso()

      let executablePath = config.executablePath
      let executableHash = config.executableHash
      let version = config.version
      let state: CuaDriverCapabilityConfig['state'] = 'not_installed'
      let code: string | undefined
      let message: string | undefined

      if (!this.managedAssetId() && !systemInstallation.found) {
        state = 'unsupported'
        code = 'cua_platform_unsupported'
        message = '当前平台暂不支持 CUA Driver 托管二进制。'
      } else if (config.source === 'system') {
        if (systemInstallation.found && systemInstallation.executablePath) {
          executablePath = systemInstallation.executablePath
          executableHash = undefined
          version = systemInstallation.version ?? version
          state = permissions.ready ? (config.enabled ? 'ready' : 'disabled') : 'needs_permissions'
          if (!permissions.ready) {
            code = 'cua_permissions_required'
            message = permissions.guidance ?? '请先在系统设置中授予辅助功能与屏幕录制权限。'
          }
        } else {
          executablePath = undefined
          executableHash = undefined
          state = 'not_installed'
          code = 'cua_system_not_found'
          message = '未检测到系统安装的 CuaDriver.app 或 cua-driver 命令，可切换为内置托管安装。'
        }
      } else {
        if (executablePath && executableHash && existsSync(executablePath)) {
          try {
            const currentHash = digest(await readFile(executablePath))
            if (currentHash !== executableHash) {
              state = 'error'
              code = 'cua_executable_hash_mismatch'
              message = '托管 CUA Driver 二进制校验不一致，请重新安装。'
            } else if (!permissions.ready) {
              state = 'needs_permissions'
              code = 'cua_permissions_required'
              message = permissions.guidance ?? '请先在系统设置中授予辅助功能与屏幕录制权限。'
            } else {
              state = config.enabled ? 'ready' : 'disabled'
            }
          } catch (error) {
            state = 'error'
            code = 'cua_diagnosis_failed'
            message = error instanceof Error ? error.message : '无法读取托管 CUA Driver 可执行文件。'
          }
        } else {
          state = 'not_installed'
          message = systemInstallation.found
            ? '检测到本机已安装系统版 CUA Driver，可直接切换使用或安装 RailWise 托管版本。'
            : '尚未安装 CUA Driver，点击「安装 CUA Driver」按需下载并校验（约 32–44 MB）。'
        }
      }

      const persisted = CuaDriverCapabilityConfig.parse({
        ...config,
        executablePath,
        executableHash,
        version,
        state,
        checkedAt,
        code,
        message
      })
      await this.save(persisted)

      const status: ManagedCuaDriverStatus = {
        ...persisted,
        permissions,
        systemInstallation
      }
      return { ok: state !== 'error' && state !== 'unsupported', status }
    })
  }

  async configure(request: CuaDriverConfigureRequest): Promise<ManagedCuaDriverResult> {
    await runSerialized(`cua-config:${this.root}`, async () => {
      const current = await this.configuration()
      if (request.expectedRevision !== current.revision) {
        throw new Error('cua_configuration_conflict')
      }
      const next = CuaDriverCapabilityConfig.parse({
        ...current,
        enabled: request.enabled,
        ...(request.source ? { source: request.source } : {}),
        executionMode: request.executionMode,
        deliveryPreference: request.deliveryPreference,
        showVisualOverlay: request.showVisualOverlay,
        showLivePreview: request.showLivePreview,
        blockedAppIds: [...new Set(request.blockedAppIds.map((v) => v.trim()).filter(Boolean))],
        revision: current.revision + 1
      })
      await this.save(next)
    })
    return this.diagnose()
  }

  async upsertAppGrant(request: CuaDriverUpsertAppGrantRequest): Promise<ManagedCuaDriverResult> {
    await runSerialized(`cua-config:${this.root}`, async () => {
      const current = await this.configuration()
      if (request.expectedRevision !== undefined && request.expectedRevision !== current.revision) {
        throw new Error('cua_configuration_conflict')
      }
      const normalized = normalizeCuaAppId(request.appId)
      const grant = CuaAppGrantSchema.parse({
        appId: request.appId.trim(),
        displayName: request.displayName.trim(),
        ...(request.executablePath?.trim() ? { executablePath: request.executablePath.trim() } : {}),
        decision: request.decision,
        scope: 'persistent',
        updatedAt: this.nowIso()
      })
      const filtered = current.appGrants.filter((item) => normalizeCuaAppId(item.appId) !== normalized)
      const next = CuaDriverCapabilityConfig.parse({
        ...current,
        appGrants: [grant, ...filtered],
        revision: current.revision + 1
      })
      await this.save(next)
    })
    return this.diagnose()
  }

  async revokeAppGrant(request: CuaDriverRevokeAppGrantRequest): Promise<ManagedCuaDriverResult> {
    await runSerialized(`cua-config:${this.root}`, async () => {
      const current = await this.configuration()
      if (request.expectedRevision !== undefined && request.expectedRevision !== current.revision) {
        throw new Error('cua_configuration_conflict')
      }
      const normalized = normalizeCuaAppId(request.appId)
      const next = CuaDriverCapabilityConfig.parse({
        ...current,
        appGrants: current.appGrants.filter((item) => normalizeCuaAppId(item.appId) !== normalized),
        revision: current.revision + 1
      })
      await this.save(next)
    })
    return this.diagnose()
  }

  private managedAssetId(): string | null {
    if (this.target.platform === 'darwin' && (this.target.arch === 'arm64' || this.target.arch === 'x64')) {
      return 'cua-driver-darwin-universal'
    }
    if (this.target.platform === 'win32' && this.target.arch === 'x64') {
      return 'cua-driver-win32-x64'
    }
    return null
  }
}

async function extractCuaExecutable(
  bytes: Buffer,
  archiveName: string,
  target: string,
  executable: string
): Promise<void> {
  if (archiveName.endsWith('.zip')) {
    const zip = await JSZip.loadAsync(bytes, { checkCRC32: true })
    const matches = Object.values(zip.files).filter((entry) => !entry.dir && basename(entry.name) === executable)
    if (matches.length !== 1 || (Number(matches[0]!.unixPermissions ?? 0) & 0o170000) === 0o120000) {
      throw new Error('cua_archive_invalid')
    }
    const content = await matches[0]!.async('nodebuffer')
    if (!content.length || content.length > MAX_EXTRACTED_BINARY_BYTES) {
      throw new Error('cua_executable_size_invalid')
    }
    await writeFile(join(target, executable), content, { mode: 0o600 })
    return
  }
  const archive = join(target, archiveName)
  await writeFile(archive, bytes, { mode: 0o600 })
  const listing = await executeFile('tar', ['-tzf', archive], { timeout: 15_000, maxBuffer: 2 * 1024 * 1024 })
  const members = String(listing.stdout).trim().split('\n').filter(Boolean)
  const names = members.filter((name) => basename(name) === executable)
  if (names.length !== 1 || members.some((name) => name.startsWith('/') || name.split('/').includes('..'))) {
    throw new Error('cua_archive_invalid')
  }
  const result = await executeFile('tar', ['-xOzf', archive, names[0]!], {
    encoding: 'buffer',
    timeout: 30_000,
    maxBuffer: MAX_EXTRACTED_BINARY_BYTES
  })
  if (!result.stdout.length || result.stdout.length > MAX_EXTRACTED_BINARY_BYTES) {
    throw new Error('cua_executable_size_invalid')
  }
  await writeFile(join(target, executable), result.stdout, { mode: 0o700 })
  await rm(archive)
}

async function defaultCheckOsPermissions(platform: string, prompt: boolean): Promise<CuaOsPermissionStatus> {
  if (platform === 'darwin') {
    try {
      const electron = await import('electron')
      const accessibilityOk = electron.systemPreferences.isTrustedAccessibilityClient(prompt)
      const screenRaw = electron.systemPreferences.getMediaAccessStatus('screen')
      const screenRecording =
        screenRaw === 'granted' ? 'granted'
          : screenRaw === 'denied' ? 'denied'
            : screenRaw === 'restricted' ? 'restricted'
              : screenRaw === 'not-determined' ? 'not_determined'
                : 'unknown'
      const ready = accessibilityOk && screenRecording === 'granted'
      const missing: string[] = []
      if (!accessibilityOk) missing.push('辅助功能（Accessibility）')
      if (screenRecording !== 'granted') missing.push('屏幕录制（Screen Recording）')
      return {
        platform: 'darwin',
        accessibility: accessibilityOk ? 'granted' : 'denied',
        screenRecording,
        uiAutomationReady: true,
        ready,
        ...(missing.length
          ? { guidance: `请在「系统设置 → 隐私与安全性」中为 RailWise AI 开启：${missing.join('、')}。` }
          : {})
      }
    } catch {
      return {
        platform: 'darwin',
        accessibility: 'unknown',
        screenRecording: 'unknown',
        uiAutomationReady: true,
        ready: false,
        guidance: '无法检测 macOS 权限状态，请确认系统设置中已授予 RailWise AI 辅助功能与屏幕录制权限。'
      }
    }
  }
  if (platform === 'win32') {
    return {
      platform: 'win32',
      accessibility: 'not_applicable',
      screenRecording: 'not_applicable',
      uiAutomationReady: true,
      ready: true,
      guidance: 'Windows UI Automation 已就绪。如需操控以「管理员身份运行」的工程软件（如提权 CAD），需以相同权限启动 RailWise AI。'
    }
  }
  return {
    platform: platform === 'linux' ? 'linux' : 'other',
    accessibility: 'unknown',
    screenRecording: 'unknown',
    uiAutomationReady: false,
    ready: false,
    guidance: '当前操作系统暂未提供 CUA Driver 托管支持。'
  }
}

async function defaultOpenPermissionPane(platform: string, pane: CuaDriverPermissionPane): Promise<void> {
  if (platform !== 'darwin') return
  const electron = await import('electron')
  const url = pane === 'accessibility'
    ? 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
    : 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
  await electron.shell.openExternal(url)
}

async function defaultDetectSystemInstallation(
  platform: string,
  readVersion: (path: string) => Promise<string>
): Promise<SystemCuaDriverInstallation> {
  const candidates: string[] = []
  let appBundleFound = false
  if (platform === 'darwin') {
    if (existsSync('/Applications/CuaDriver.app')) {
      appBundleFound = true
      candidates.push('/Applications/CuaDriver.app/Contents/MacOS/cua-driver')
    }
    candidates.push(
      join(homedir(), '.local', 'bin', 'cua-driver'),
      '/opt/homebrew/bin/cua-driver',
      '/usr/local/bin/cua-driver'
    )
  } else if (platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
    candidates.push(join(localAppData, 'cua-driver', 'cua-driver.exe'))
  }
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue
    try {
      const ver = await readVersion(candidate)
      return { found: true, executablePath: candidate, version: ver, appBundleFound }
    } catch {
      return { found: true, executablePath: candidate, appBundleFound }
    }
  }
  return { found: false, appBundleFound }
}

async function defaultResolveAppIcon(executablePath: string): Promise<string | null> {
  try {
    if (!existsSync(executablePath)) return null
    const electron = await import('electron')
    const icon = await electron.app.getFileIcon(executablePath, { size: 'normal' })
    if (icon.isEmpty()) return null
    return icon.toDataURL()
  } catch {
    return null
  }
}

let service: ManagedCuaDriverService | undefined
export function getManagedCuaDriverService(): ManagedCuaDriverService {
  service ??= new ManagedCuaDriverService()
  return service
}
