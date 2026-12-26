import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import JSZip from 'jszip'
import {
  CuaAppGrantSchema,
  CuaDriverCapabilityConfig,
  normalizeCuaAppId
} from '../../../kun/src/contracts/cua-driver.js'
import type {
  CuaDragTargetInfo,
  CuaDriverConfigureRequest,
  CuaDriverPermissionPane,
  CuaDriverRevokeAppGrantRequest,
  CuaDriverSelfTestResult,
  CuaDriverUpsertAppGrantRequest,
  CuaOsPermissionStatus,
  ManagedCuaDriverResult,
  ManagedCuaDriverStatus,
  SystemCuaDriverInstallation
} from '../../shared/managed-cua-driver'
import { MAC_PACKAGE_BUNDLE_ID } from '../compat/legacy-metadata'
import { atomicWriteFile, runSerialized } from './durable-file'
import { downloadManagedDependency, managedDependency, type ManagedDependency } from './managed-dependency-download'

const executeFile = promisify(execFile)

export const CUA_DRIVER_VERSION = '0.83.0'
const DEFAULT_MAC_HOST_BUNDLE_ID = MAC_PACKAGE_BUNDLE_ID
const MAX_EXTRACTED_BINARY_BYTES = 180 * 1024 * 1024
const FALLBACK_DRAG_ICON_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAACXBIWXMAAAsTAAALEwEAmpwYAAAAYUlEQVRYhe3WMQrAMAxDUc9/6S5doVCoaSBYxH4bT+WBAJ1S0v27z2/7gB4gB8gBcoAcIAfIAXKAHAAGwAEYAAdgAByAAXAA9h6253cA5AA5QA6QA+QAOUAOkAPAAOzj9A8g4hH6p7V8cQAAAABJRU5ErkJggg=='

type Dependencies = {
  root?: string
  target?: { platform: string; arch: string }
  download?: (asset: ManagedDependency) => Promise<Buffer>
  version?: (path: string) => Promise<string>
  checkPermissions?: (prompt: boolean) => Promise<CuaOsPermissionStatus>
  requestPermission?: (pane: CuaDriverPermissionPane) => Promise<CuaOsPermissionStatus>
  resetMacPermission?: (pane: CuaDriverPermissionPane, bundleId: string) => Promise<void>
  openPermissionPane?: (pane: CuaDriverPermissionPane) => Promise<void>
  detectSystem?: () => Promise<SystemCuaDriverInstallation>
  resolveIcon?: (executablePath: string) => Promise<string | null>
  revealPath?: (targetPath: string) => Promise<void>
  relaunchApp?: () => Promise<void>
  probeSelfTest?: (input: { executablePath: string; source: 'managed' | 'system'; bundleId: string }) => Promise<CuaDriverSelfTestResult>
  resolveBundled?: () => { executablePath: string; executableHash: string; version: string } | null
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
  private readonly requestPermissionImpl: NonNullable<Dependencies['requestPermission']>
  private readonly resetMacPermissionImpl: NonNullable<Dependencies['resetMacPermission']>
  private readonly openPermissionPaneImpl: NonNullable<Dependencies['openPermissionPane']>
  private readonly detectSystemImpl: NonNullable<Dependencies['detectSystem']>
  private readonly resolveIconImpl: NonNullable<Dependencies['resolveIcon']>
  private readonly revealPathImpl: NonNullable<Dependencies['revealPath']>
  private readonly relaunchAppImpl: NonNullable<Dependencies['relaunchApp']>
  private readonly probeSelfTestImpl: NonNullable<Dependencies['probeSelfTest']>
  private readonly resolveBundledImpl: NonNullable<Dependencies['resolveBundled']>
  private readonly asset?: ManagedDependency
  private readonly nowIso: () => string
  private readonly iconCache = new Map<string, string | null>()
  private cachedDragPayload: { file: string; icon: import('electron').NativeImage | null; bundleId: string } | null = null

  constructor(deps: Dependencies = {}) {
    this.root = resolve(deps.root ?? join(process.env.WORKWISE_TOOLS_ROOT || join(homedir(), '.workwise', 'tools'), 'cua-driver'))
    this.target = deps.target ?? { platform: process.platform, arch: process.arch }
    this.download = deps.download ?? downloadManagedDependency
    this.version = deps.version ?? (async (path) =>
      String((await executeFile(path, ['--version'], { shell: false, windowsHide: true, timeout: 10_000, maxBuffer: 64 * 1024 })).stdout).trim()
    )
    this.checkPermissionsImpl = deps.checkPermissions ?? ((prompt) => defaultCheckOsPermissions(this.target.platform, prompt))
    this.requestPermissionImpl = deps.requestPermission ?? ((pane) => defaultRequestOsPermission(this.target.platform, pane))
    this.resetMacPermissionImpl = deps.resetMacPermission ?? ((pane, bundleId) => defaultResetMacTccPermission(this.target.platform, pane, bundleId))
    this.openPermissionPaneImpl = deps.openPermissionPane ?? ((pane) => defaultOpenPermissionPane(this.target.platform, pane))
    this.detectSystemImpl = deps.detectSystem ?? (() => defaultDetectSystemInstallation(this.target.platform, this.version))
    this.resolveIconImpl = deps.resolveIcon ?? defaultResolveAppIcon
    this.revealPathImpl = deps.revealPath ?? defaultRevealPathInFinder
    this.relaunchAppImpl = deps.relaunchApp ?? defaultRelaunchApp
    this.probeSelfTestImpl = deps.probeSelfTest ?? ((input) => defaultRunDriverSelfTest(input, this.target.platform, this.nowIso))
    this.resolveBundledImpl = deps.resolveBundled ?? (() => defaultResolveBundledCuaDriver(this.target.platform, this.target.arch))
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
    const [raw, config, sys] = await Promise.all([
      this.checkPermissionsImpl(prompt),
      this.configuration().catch(() => CuaDriverCapabilityConfig.parse({})),
      this.detectSystemImpl().catch(() => ({ found: false }))
    ])
    return this.attachDragTarget(raw, config.source, sys)
  }

  async openPermissionSettings(pane: CuaDriverPermissionPane): Promise<void> {
    await this.openPermissionPaneImpl(pane)
  }

  async requestPermission(pane: CuaDriverPermissionPane): Promise<CuaOsPermissionStatus> {
    const [config, sys] = await Promise.all([
      this.configuration().catch(() => CuaDriverCapabilityConfig.parse({})),
      this.detectSystemImpl().catch(() => ({ found: false }))
    ])
    const raw = await this.requestPermissionImpl(pane)
    return this.attachDragTarget(raw, config.source, sys)
  }

  async resetMacPermission(pane: CuaDriverPermissionPane): Promise<CuaOsPermissionStatus> {
    const [config, sys] = await Promise.all([
      this.configuration().catch(() => CuaDriverCapabilityConfig.parse({})),
      this.detectSystemImpl().catch(() => ({ found: false }))
    ])
    const dragInfo = resolveMacDragTargetMeta(this.target.platform, config.source, sys)
    await this.resetMacPermissionImpl(pane, dragInfo.bundleId)
    const raw = await this.requestPermissionImpl(pane)
    return this.attachDragTarget(raw, config.source, sys)
  }

  getDragPayloadSync(): { file: string; icon: import('electron').NativeImage } | null {
    if (!this.cachedDragPayload || !this.cachedDragPayload.file || !this.cachedDragPayload.icon) {
      return null
    }
    return { file: this.cachedDragPayload.file, icon: this.cachedDragPayload.icon }
  }

  async revealAppInFinder(): Promise<void> {
    const [config, sys] = await Promise.all([
      this.configuration().catch(() => CuaDriverCapabilityConfig.parse({})),
      this.detectSystemImpl().catch(() => ({ found: false }))
    ])
    const meta = resolveMacDragTargetMeta(this.target.platform, config.source, sys)
    if (meta.appPath) {
      await this.revealPathImpl(meta.appPath)
    }
  }

  async relaunchForPermissions(): Promise<void> {
    // Persist enabled + act + foreground BEFORE relaunching so the restarted
    // app immediately advertises all cua_* tools once Screen Recording activates.
    await runSerialized(`cua-config:${this.root}`, async () => {
      const current = await this.configuration()
      const bundled = this.resolveBundledImpl()
      const next = CuaDriverCapabilityConfig.parse({
        ...current,
        ...(bundled && current.source !== 'system'
          ? {
              executablePath: bundled.executablePath,
              executableHash: bundled.executableHash,
              version: bundled.version
            }
          : {}),
        enabled: true,
        userDisabled: false,
        executionMode: 'act',
        deliveryPreference: current.deliveryPreferenceExplicit ? current.deliveryPreference : 'foreground',
        revision: current.revision + 1
      })
      await this.save(next)
    }).catch(() => undefined)
    await this.relaunchAppImpl()
  }

  async completeSetup(): Promise<ManagedCuaDriverResult> {
    await runSerialized(`cua-config:${this.root}`, async () => {
      const current = await this.configuration()
      const next = CuaDriverCapabilityConfig.parse({
        ...current,
        enabled: true,
        userDisabled: false,
        executionMode: 'act',
        deliveryPreference: current.deliveryPreferenceExplicit ? current.deliveryPreference : 'foreground',
        revision: current.revision + 1
      })
      await this.save(next)
    })
    return this.diagnose()
  }

  async focusTargetApp(input: { appId?: string; executablePath?: string }): Promise<boolean> {
    const execPath = input.executablePath?.trim()
    const appId = input.appId?.trim()
    if (this.target.platform === 'darwin') {
      if (execPath && execPath.toLowerCase().endsWith('.app') && existsSync(execPath)) {
        try {
          const electron = await import('electron')
          const err = await electron.shell.openPath(execPath)
          if (!err) return true
        } catch { /* fallback to open -b */ }
      }
      if (appId && /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/.test(appId)) {
        try {
          await executeFile('/usr/bin/open', ['-b', appId], { shell: false, timeout: 5_000 })
          return true
        } catch { /* ignore */ }
      }
      return false
    }
    if (this.target.platform === 'win32' && execPath && existsSync(execPath)) {
      try {
        const electron = await import('electron')
        const err = await electron.shell.openPath(execPath)
        return !err
      } catch {
        return false
      }
    }
    return false
  }

  async runSelfTest(): Promise<CuaDriverSelfTestResult> {
    const diag = await this.diagnose()
    const cfg = diag.status
    if (!cfg.executablePath || !existsSync(cfg.executablePath)) {
      return {
        ok: false,
        checkedAt: this.nowIso(),
        accessibility: cfg.permissions.accessibility === 'granted',
        screenRecording: cfg.permissions.screenRecording === 'granted',
        screenRecordingNeedsRestart: false,
        message: '尚未安装 CUA Driver，请先完成第 1 步驱动下载与校验。'
      }
    }
    const dragInfo = resolveMacDragTargetMeta(this.target.platform, cfg.source, cfg.systemInstallation)
    const result = await this.probeSelfTestImpl({
      executablePath: cfg.executablePath,
      source: cfg.source,
      bundleId: dragInfo.bundleId
    })
    // Detect classic macOS Screen Recording grant-requires-relaunch mismatch.
    const mainScreenGranted = cfg.permissions.screenRecording === 'granted'
    const needsRestart =
      this.target.platform === 'darwin' &&
      (result.screenRecordingNeedsRestart || (mainScreenGranted && !result.screenRecording))
    return {
      ...result,
      screenRecordingNeedsRestart: needsRestart,
      ok: result.ok && !needsRestart
    }
  }

  private async attachDragTarget(
    raw: CuaOsPermissionStatus,
    source: 'managed' | 'system',
    sys: SystemCuaDriverInstallation
  ): Promise<CuaOsPermissionStatus> {
    if (this.target.platform !== 'darwin') return raw
    const meta = resolveMacDragTargetMeta(this.target.platform, source, sys)
    let iconDataUrl: string | null = null
    if (meta.appPath && existsSync(meta.appPath)) {
      iconDataUrl = await this.resolveAppIcons([meta.appPath]).then((map) => map[meta.appPath!] ?? null).catch(() => null)
      await this.warmDragIconCache(meta.appPath, meta.bundleId, iconDataUrl)
    }
    const dragTarget: CuaDragTargetInfo = {
      ...meta,
      iconDataUrl
    }
    return { ...raw, dragTarget }
  }

  private async warmDragIconCache(file: string, bundleId: string, iconDataUrl: string | null): Promise<void> {
    try {
      const electron = await import('electron')
      let img: import('electron').NativeImage | null = null
      if (iconDataUrl) {
        img = electron.nativeImage.createFromDataURL(iconDataUrl)
      }
      if (!img || img.isEmpty()) {
        try {
          img = await electron.app.getFileIcon(file, { size: 'normal' })
        } catch { /* fallback below */ }
      }
      if (!img || img.isEmpty()) {
        img = electron.nativeImage.createFromDataURL(FALLBACK_DRAG_ICON_DATA_URL)
      }
      const resized = img.resize({ width: 48, height: 48 })
      this.cachedDragPayload = { file, icon: resized.isEmpty() ? img : resized, bundleId }
    } catch {
      // Headless unit test environments without Electron nativeImage safely skip drag cache.
    }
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
      const rawPermissions = await this.checkPermissionsImpl(false)
      const systemInstallation = await this.detectSystemImpl()
      const permissions = await this.attachDragTarget(rawPermissions, config.source, systemInstallation)
      const checkedAt = this.nowIso()

      let executablePath = config.executablePath
      let executableHash = config.executableHash
      let version = config.version
      let enabled = config.enabled
      let executionMode = config.executionMode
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
          state = permissions.ready ? (enabled ? 'ready' : 'disabled') : 'needs_permissions'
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
        // Prefer the bundled MIT sidecar shipped inside RailWise AI (zero download!).
        const bundled = this.resolveBundledImpl()
        if (bundled && existsSync(bundled.executablePath)) {
          executablePath = bundled.executablePath
          executableHash = bundled.executableHash
          version = bundled.version
          // Auto-enable out-of-the-box ONLY on a genuinely uninitialized fresh config
          // when bundled driver + OS permissions are already ready and the user has
          // never explicitly turned Computer Use off. If a persisted config already
          // exists with enabled=false (including legacy configs prior to userDisabled),
          // preserve the disabled choice instead of unexpectedly flipping it back ON.
          const isUninitializedConfig = !config.checkedAt && config.revision === 0
          if (permissions.ready && !config.userDisabled && !enabled && isUninitializedConfig) {
            enabled = true
            executionMode = 'act'
          }
          if (!permissions.ready) {
            state = 'needs_permissions'
            code = 'cua_permissions_required'
            message = permissions.guidance ?? '请先在系统设置中授予辅助功能与屏幕录制权限。'
          } else {
            state = enabled ? 'ready' : 'disabled'
          }
        } else if (executablePath && executableHash && existsSync(executablePath)) {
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
              state = enabled ? 'ready' : 'disabled'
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
            : '尚未检测到内置 CUA Driver，点击「安装 CUA Driver」按需下载并校验。'
        }
      }

      // Gentle v0.6.4 migration: upgrade implicit legacy `smart_background`
      // default to foreground WYSIWYG without touching explicit user choices,
      // app grants, or blockedAppIds.
      const deliveryPreference =
        !config.deliveryPreferenceExplicit && config.deliveryPreference === 'smart_background'
          ? 'foreground'
          : config.deliveryPreference

      const persisted = CuaDriverCapabilityConfig.parse({
        ...config,
        enabled,
        executionMode,
        deliveryPreference,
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
        userDisabled: !request.enabled,
        ...(request.source ? { source: request.source } : {}),
        executionMode: request.executionMode,
        deliveryPreference: request.deliveryPreference,
        deliveryPreferenceExplicit: true,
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

async function defaultRequestOsPermission(
  platform: string,
  pane: CuaDriverPermissionPane
): Promise<CuaOsPermissionStatus> {
  if (platform !== 'darwin') {
    return defaultCheckOsPermissions(platform, false)
  }
  try {
    const electron = await import('electron')
    if (pane === 'accessibility') {
      // Passing prompt=true invokes AXIsProcessTrustedWithOptions({kAXTrustedCheckOptionPrompt: true}),
      // which both registers RailWise AI in Privacy -> Accessibility and shows Apple's native prompt.
      const trusted = electron.systemPreferences.isTrustedAccessibilityClient(true)
      if (!trusted) {
        await defaultOpenPermissionPane(platform, 'accessibility')
      }
    } else {
      // Trigger a lightweight 1x1 screen capture probe so macOS registers RailWise AI in
      // Privacy -> Screen & System Audio Recording and shows the native consent sheet.
      try {
        await electron.desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } })
      } catch {
        // Expected before user grants permission.
      }
      const status = electron.systemPreferences.getMediaAccessStatus('screen')
      if (status !== 'granted') {
        await defaultOpenPermissionPane(platform, 'screen')
      }
    }
  } catch {
    await defaultOpenPermissionPane(platform, pane).catch(() => undefined)
  }
  return defaultCheckOsPermissions(platform, false)
}

async function defaultResetMacTccPermission(
  platform: string,
  pane: CuaDriverPermissionPane,
  bundleId: string
): Promise<void> {
  if (platform !== 'darwin') return
  const cleaned = bundleId.trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/.test(cleaned)) {
    throw new Error('invalid_bundle_id')
  }
  const serviceName = pane === 'accessibility' ? 'Accessibility' : 'ScreenCapture'
  await executeFile('/usr/bin/tccutil', ['reset', serviceName, cleaned], {
    shell: false,
    timeout: 10_000,
    maxBuffer: 64 * 1024
  })
}

async function defaultRevealPathInFinder(targetPath: string): Promise<void> {
  if (!targetPath || !existsSync(targetPath)) return
  const electron = await import('electron')
  electron.shell.showItemInFolder(targetPath)
}

async function defaultRelaunchApp(): Promise<void> {
  const electron = await import('electron')
  // Always pin execPath so macOS relaunches THIS exact .app bundle (e.g. a signed
  // candidate build) instead of LaunchServices jumping to an older /Applications copy.
  electron.app.relaunch({
    execPath: process.execPath,
    args: process.argv.slice(1)
  })
  electron.app.exit(0)
}

export function defaultResolveBundledCuaDriver(
  platform: string,
  arch: string
): { executablePath: string; executableHash: string; version: string } | null {
  const executableName = platform === 'win32' ? 'cua-driver.exe' : 'cua-driver'
  const candidateDirs: string[] = []
  if (typeof process.resourcesPath === 'string' && process.resourcesPath) {
    candidateDirs.push(join(process.resourcesPath, 'app.asar.unpacked', 'sidecars', 'cua-driver'))
  }
  candidateDirs.push(join(process.cwd(), 'build', 'sidecars', `cua-driver-${platform}-${arch}`))

  for (const dir of candidateDirs) {
    const binPath = join(dir, executableName)
    const manifestPath = join(dir, 'sidecar-manifest.json')
    if (!existsSync(binPath)) continue
    try {
      let version = CUA_DRIVER_VERSION
      if (existsSync(manifestPath)) {
        const meta = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
          version?: string
        }
        if (typeof meta.version === 'string' && meta.version.trim()) version = meta.version.trim()
      }
      const bytes = readFileSync(binPath)
      if (bytes.length < 1024 * 1024) continue
      // Note: macOS Developer ID / Windows Authenticode signing mutates the
      // executable bytes after sidecar-manifest.json is written, so compute the
      // live hash from the signed bundled binary protected by the app signature.
      const actualHash = digest(bytes)
      return { executablePath: binPath, executableHash: actualHash, version }
    } catch {
      continue
    }
  }
  return null
}

export function resolveMacDragTargetMeta(
  platform: string,
  source: 'managed' | 'system',
  sys: SystemCuaDriverInstallation,
  execPath = process.execPath
): Omit<CuaDragTargetInfo, 'iconDataUrl'> {
  if (platform !== 'darwin') {
    return {
      supported: false,
      appName: 'RailWise AI',
      bundleId: DEFAULT_MAC_HOST_BUNDLE_ID,
      isPackagedApp: false
    }
  }
  if (source === 'system' && sys.appBundleFound && existsSync('/Applications/CuaDriver.app')) {
    return {
      supported: true,
      appPath: '/Applications/CuaDriver.app',
      appName: 'CuaDriver.app',
      bundleId: 'ai.cua.driver',
      isPackagedApp: true
    }
  }

  // Walk upwards from process.execPath to locate the enclosing `.app` bundle
  // (e.g. /Applications/RailWise AI.app/Contents/MacOS/RailWise AI -> /Applications/RailWise AI.app).
  let current = resolve(execPath)
  let enclosingApp: string | undefined
  for (let i = 0; i < 8; i += 1) {
    if (current.toLowerCase().endsWith('.app')) {
      enclosingApp = current
      break
    }
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }

  const isPackagedRailWise = Boolean(enclosingApp && !/electron\.app$/i.test(basename(enclosingApp)))
  if (isPackagedRailWise && enclosingApp && existsSync(enclosingApp)) {
    return {
      supported: true,
      appPath: enclosingApp,
      appName: basename(enclosingApp),
      bundleId: DEFAULT_MAC_HOST_BUNDLE_ID,
      isPackagedApp: true
    }
  }

  if (existsSync('/Applications/RailWise AI.app')) {
    return {
      supported: true,
      appPath: '/Applications/RailWise AI.app',
      appName: 'RailWise AI.app',
      bundleId: DEFAULT_MAC_HOST_BUNDLE_ID,
      isPackagedApp: true
    }
  }

  return {
    supported: Boolean(enclosingApp && existsSync(enclosingApp)),
    ...(enclosingApp && existsSync(enclosingApp) ? { appPath: enclosingApp } : {}),
    appName: enclosingApp ? basename(enclosingApp) : 'RailWise AI.app',
    bundleId: DEFAULT_MAC_HOST_BUNDLE_ID,
    isPackagedApp: false
  }
}

export function buildSelfTestCheckPermissionsArgs(platform: string): Record<string, unknown> {
  // Windows cua-driver.exe check_permissions schema enforces additionalProperties: false
  // and ONLY accepts `prompt` (macOS-only `probe_direct_capture` is rejected on Windows!).
  return platform === 'darwin'
    ? { prompt: false, probe_direct_capture: false }
    : { prompt: false }
}

export function buildSelfTestPlan(platform: string): {
  runCheckPermissions: boolean
  listMethod: 'list_apps' | 'list_windows'
  probeScreenSize: boolean
  probeDesktopCapture: boolean
} {
  // On Windows, there is no macOS TCC Accessibility/Screen Recording gate, and cua-driver.exe's
  // `check_permissions` shells out to a cold PowerShell/UIA check that takes 25-35s and can time
  // out on busy systems. Probing live `get_screen_size` + `list_windows` + `get_desktop_state`
  // completes in < 1s and directly proves Win32 desktop, window enumeration, and capture health!
  if (platform === 'darwin') {
    return {
      runCheckPermissions: true,
      listMethod: 'list_apps',
      probeScreenSize: false,
      probeDesktopCapture: false
    }
  }
  return {
    runCheckPermissions: false,
    listMethod: 'list_windows',
    probeScreenSize: true,
    probeDesktopCapture: true
  }
}

export function buildSelfTestMcpArgs(input: {
  platform: string
  source: 'managed' | 'system'
  bundleId: string
  version?: string
}): string[] {
  if (input.platform === 'darwin' && input.source === 'managed') {
    return ['mcp', '--direct', '--embedded', '--host-bundle-id', input.bundleId]
  }
  if (input.platform !== 'darwin') {
    const match = input.version?.match(/^(\d+)\.(\d+)\.(\d+)/)
    const isV080Plus = match ? (Number(match[1]) > 0 || Number(match[2]) >= 80) : false
    if (input.source === 'managed' || isV080Plus) {
      return ['mcp', '--legacy-mcp']
    }
  }
  return ['mcp']
}

async function defaultRunDriverSelfTest(
  input: { executablePath: string; source: 'managed' | 'system'; bundleId: string; version?: string },
  platform: string,
  nowIso: () => string
): Promise<CuaDriverSelfTestResult> {
  const isMac = platform === 'darwin'
  const plan = buildSelfTestPlan(platform)
  const args = buildSelfTestMcpArgs({
    platform,
    source: input.source,
    bundleId: input.bundleId,
    version: input.version
  })
  const env: Record<string, string> = {}
  for (const key of ['PATH', 'Path', 'HOME', 'USERPROFILE', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL']) {
    if (process.env[key] !== undefined) env[key] = process.env[key]!
  }
  if (isMac && input.source === 'managed') {
    env.CUA_DRIVER_EMBEDDED = '1'
    env.CUA_DRIVER_HOST_BUNDLE_ID = input.bundleId
  }

  const transport = new StdioClientTransport({
    command: input.executablePath,
    args,
    env
  })
  const client = new Client({ name: 'railwise-cua-selftest', version: '0.7.0' }, { capabilities: {} })
  try {
    await client.connect(transport)
    const permRaw = plan.runCheckPermissions
      ? await client.callTool(
          { name: 'check_permissions', arguments: buildSelfTestCheckPermissionsArgs(platform) },
          undefined,
          { timeout: 10_000 }
        )
      : undefined
    const screenRaw = plan.probeScreenSize
      ? await client.callTool(
          { name: 'get_screen_size', arguments: {} },
          undefined,
          { timeout: 10_000 }
        )
      : undefined
    const appsRaw = await client.callTool(
      plan.listMethod === 'list_apps'
        ? { name: 'list_apps', arguments: {} }
        : { name: 'list_windows', arguments: { on_screen_only: true } },
      undefined,
      { timeout: 10_000 }
    )
    const desktopRaw = plan.probeDesktopCapture
      ? await client.callTool(
          { name: 'get_desktop_state', arguments: { max_image_dimension: 320 } },
          undefined,
          { timeout: 15_000 }
        )
      : undefined

    const permFailed = Boolean(permRaw && typeof permRaw === 'object' && (permRaw as { isError?: unknown }).isError === true)
    const screenFailed = Boolean(screenRaw && typeof screenRaw === 'object' && (screenRaw as { isError?: unknown }).isError === true)
    const appsFailed = Boolean(appsRaw && typeof appsRaw === 'object' && (appsRaw as { isError?: unknown }).isError === true)
    const desktopFailed = Boolean(desktopRaw && typeof desktopRaw === 'object' && (desktopRaw as { isError?: unknown }).isError === true)

    const structured = (permRaw && typeof permRaw === 'object' && 'structuredContent' in permRaw
      ? (permRaw as { structuredContent?: Record<string, unknown> }).structuredContent
      : undefined) ?? {}
    const sourceInfo = (structured.source && typeof structured.source === 'object'
      ? structured.source as Record<string, unknown>
      : {})
    const accessibility = isMac ? structured.accessibility === true : !permFailed && !screenFailed && !appsFailed
    const screenRecording = isMac ? structured.screen_recording === true : !desktopFailed
    const responsibleBundleId = typeof sourceInfo.responsible_bundle_id === 'string' && sourceInfo.responsible_bundle_id
      ? sourceInfo.responsible_bundle_id
      : undefined
    const responsibleExecutable = typeof sourceInfo.responsible_executable === 'string' && sourceInfo.responsible_executable
      ? sourceInfo.responsible_executable
      : undefined

    let appCount: number | undefined
    if (appsRaw && typeof appsRaw === 'object' && 'structuredContent' in appsRaw) {
      const sc = (appsRaw as { structuredContent?: Record<string, unknown> }).structuredContent
      if (sc && Array.isArray(sc.apps)) appCount = sc.apps.length
      else if (sc && Array.isArray(sc.windows)) appCount = sc.windows.length
    }
    if (appCount === undefined && appsRaw && typeof appsRaw === 'object' && 'content' in appsRaw) {
      const content = (appsRaw as { content?: Array<{ type?: string; text?: string }> }).content
      const txt = content?.find((c) => c.type === 'text' && typeof c.text === 'string')?.text
      if (txt) {
        try {
          const parsed = JSON.parse(txt) as { apps?: unknown[] } | unknown[]
          appCount = Array.isArray(parsed) ? parsed.length : Array.isArray(parsed.apps) ? parsed.apps.length : undefined
        } catch {
          const lines = txt.split('\n').filter((line) => /\bpid\b|\d+/.test(line))
          if (lines.length) appCount = lines.length
        }
      }
    }

    const ok = accessibility && screenRecording
    const missing: string[] = []
    if (!accessibility) missing.push('辅助功能（Accessibility）')
    if (!screenRecording) missing.push('屏幕录制（Screen Recording）')
    const message = ok
      ? `实机自检通过：子进程已继承宿主权限${responsibleBundleId ? `（${responsibleBundleId}）` : ''}${appCount !== undefined ? `，已识别 ${appCount} 个桌面应用` : ''}。`
      : `实机自检未通过：CUA Driver 子进程尚未获得 ${missing.join('、')}${responsibleBundleId ? `（当前责任进程：${responsibleBundleId}）` : ''}。请确认将应用图标拖入系统设置列表并开启开关。`

    return {
      ok,
      checkedAt: nowIso(),
      executablePath: input.executablePath,
      responsibleBundleId,
      responsibleExecutable,
      accessibility,
      screenRecording,
      screenRecordingNeedsRestart: false,
      appCount,
      message
    }
  } catch (error) {
    return {
      ok: false,
      checkedAt: nowIso(),
      executablePath: input.executablePath,
      accessibility: false,
      screenRecording: false,
      screenRecordingNeedsRestart: false,
      message: `CUA Driver 自检启动失败：${error instanceof Error ? error.message : String(error)}`
    }
  } finally {
    try { await client.close() } catch { /* ignore */ }
  }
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
