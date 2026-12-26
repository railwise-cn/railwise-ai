import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { afterEach, describe, expect, it } from 'vitest'
import { MAC_PACKAGE_BUNDLE_ID } from '../compat/legacy-metadata'
import {
  ManagedCuaDriverService,
  CUA_DRIVER_VERSION,
  buildSelfTestCheckPermissionsArgs,
  buildSelfTestMcpArgs,
  buildSelfTestPlan,
  resolveMacDragTargetMeta
} from './managed-cua-driver-service'
import type { ManagedDependency } from './managed-dependency-download'

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ww-cua-svc-'))
  tempDirs.push(dir)
  return dir
}

describe('ManagedCuaDriverService', () => {
  it('installs verified zip binary, rejects tampered digests, and manages per-app grants with optimistic locking', async () => {
    const dir = makeTempDir()
    const zip = new JSZip()
    zip.file('cua-driver.exe', Buffer.from('FAKE-CUA-BINARY-PAYLOAD'))
    const archiveBytes = await zip.generateAsync({ type: 'nodebuffer' })
    const archiveSha = createHash('sha256').update(archiveBytes).digest('hex')
    const licenseBytes = Buffer.from('MIT License')

    const customAsset: ManagedDependency = {
      id: 'cua-driver-win32-x64',
      component: 'cua-driver',
      version: CUA_DRIVER_VERSION,
      role: 'binary',
      name: 'cua-driver-rs-0.76.1-windows-x86_64-binary.zip',
      sourceUrl: 'https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.76.1/cua-driver-rs-0.76.1-windows-x86_64-binary.zip',
      license: 'MIT',
      size: archiveBytes.length,
      sha256: archiveSha,
      mirrorPath: `cua-driver/${CUA_DRIVER_VERSION}/${archiveSha}/cua-driver-rs-0.76.1-windows-x86_64-binary.zip`
    }

    const svc = new ManagedCuaDriverService({
      root: dir,
      target: { platform: 'win32', arch: 'x64' },
      resolveBundled: () => null,
      asset: customAsset,
      download: async (asset) => (asset.id === 'cua-driver-license' ? licenseBytes : archiveBytes),
      version: async () => `cua-driver ${CUA_DRIVER_VERSION}`,
      checkPermissions: async () => ({
        platform: 'win32',
        accessibility: 'not_applicable',
        screenRecording: 'not_applicable',
        uiAutomationReady: true,
        ready: true
      }),
      detectSystem: async () => ({ found: false }),
      resolveIcon: async (p) => (p.includes('EXCEL') ? 'data:image/png;base64,AAA=' : null)
    })

    // Initially not installed
    const initial = await svc.diagnose()
    expect(initial.status.state).toBe('not_installed')

    // Install verified archive -> disabled until user explicitly enables
    const installed = await svc.install()
    expect(installed.ok).toBe(true)
    expect(installed.status.state).toBe('disabled')
    expect(installed.status.version).toBe(CUA_DRIVER_VERSION)
    expect(installed.status.executablePath).toContain('cua-driver.exe')

    // Configure enabled + act mode with valid expectedRevision
    const enabled = await svc.configure({
      enabled: true,
      executionMode: 'act',
      deliveryPreference: 'background_first',
      showVisualOverlay: true,
      showLivePreview: true,
      blockedAppIds: ['com.secret.vault'],
      expectedRevision: installed.status.revision
    })
    expect(enabled.ok).toBe(true)
    expect(enabled.status.state).toBe('ready')
    expect(enabled.status.executionMode).toBe('act')

    // Stale expectedRevision throws conflict
    await expect(
      svc.configure({
        enabled: false,
        executionMode: 'observe',
        deliveryPreference: 'background_first',
        showVisualOverlay: true,
        showLivePreview: true,
        blockedAppIds: [],
        expectedRevision: 0
      })
    ).rejects.toThrow('cua_configuration_conflict')

    // Per-app grant upsert & revoke + icon lookup
    const granted = await svc.upsertAppGrant({
      appId: 'C:\\Program Files\\Microsoft Office\\EXCEL.EXE',
      displayName: 'Microsoft Excel',
      executablePath: 'C:\\Program Files\\Microsoft Office\\EXCEL.EXE',
      decision: 'allow_act'
    })
    expect(granted.status.appGrants).toHaveLength(1)
    expect(granted.status.appGrants[0]!.decision).toBe('allow_act')

    const icons = await svc.resolveAppIcons(['C:\\Program Files\\Microsoft Office\\EXCEL.EXE'])
    expect(icons['C:\\Program Files\\Microsoft Office\\EXCEL.EXE']).toBe('data:image/png;base64,AAA=')

    const revoked = await svc.revokeAppGrant({ appId: 'c:\\program files\\microsoft office\\excel.exe' })
    expect(revoked.status.appGrants).toHaveLength(0)

    // Tampered archive is rejected
    const badSvc = new ManagedCuaDriverService({
      root: makeTempDir(),
      target: { platform: 'win32', arch: 'x64' },
      resolveBundled: () => null,
      asset: customAsset,
      download: async () => Buffer.from('TAMPERED'),
      version: async () => `cua-driver ${CUA_DRIVER_VERSION}`,
      checkPermissions: async () => ({
        platform: 'win32',
        accessibility: 'not_applicable',
        screenRecording: 'not_applicable',
        uiAutomationReady: true,
        ready: true
      }),
      detectSystem: async () => ({ found: false })
    })
    const badRes = await badSvc.install()
    expect(badRes.ok).toBe(false)
    expect(badRes.status.code).toBe('cua_install_failed')
  })

  it('reports needs_permissions on macOS when Accessibility or Screen Recording is missing', async () => {
    const dir = makeTempDir()
    const svc = new ManagedCuaDriverService({
      root: dir,
      target: { platform: 'darwin', arch: 'arm64' },
      detectSystem: async () => ({ found: true, executablePath: '/Applications/CuaDriver.app/Contents/MacOS/cua-driver', version: '0.76.1', appBundleFound: true }),
      checkPermissions: async () => ({
        platform: 'darwin',
        accessibility: 'denied',
        screenRecording: 'granted',
        uiAutomationReady: true,
        ready: false,
        guidance: '请在系统设置中授予辅助功能权限。'
      })
    })
    const diag0 = await svc.diagnose()
    const switched = await svc.configure({
      enabled: true,
      source: 'system',
      executionMode: 'observe',
      deliveryPreference: 'background_first',
      showVisualOverlay: true,
      showLivePreview: true,
      blockedAppIds: [],
      expectedRevision: diag0.status.revision
    })
    expect(switched.status.state).toBe('needs_permissions')
    expect(switched.status.permissions.accessibility).toBe('denied')
  })

  it('supports macOS drag target resolution, permission request/reset, self-test restart detection, and completeSetup()', async () => {
    const dir = makeTempDir()
    const zip = new JSZip()
    zip.file('cua-driver.exe', Buffer.from('FAKE-CUA-BINARY'))
    const archiveBytes = await zip.generateAsync({ type: 'nodebuffer' })
    const archiveSha = createHash('sha256').update(archiveBytes).digest('hex')
    const customAsset: ManagedDependency = {
      id: 'cua-driver-win32-x64',
      component: 'cua-driver',
      version: CUA_DRIVER_VERSION,
      role: 'binary',
      name: 'cua-driver-rs-0.76.1-windows-x86_64-binary.zip',
      sourceUrl: 'https://example.invalid/cua.zip',
      license: 'MIT',
      size: archiveBytes.length,
      sha256: archiveSha,
      mirrorPath: `cua-driver/${CUA_DRIVER_VERSION}/${archiveSha}/cua.zip`
    }

    const calls: string[] = []
    const svc = new ManagedCuaDriverService({
      root: dir,
      target: { platform: 'win32', arch: 'x64' },
      resolveBundled: () => null,
      asset: customAsset,
      download: async (a) => (a.id === 'cua-driver-license' ? Buffer.from('MIT') : archiveBytes),
      version: async () => `cua-driver ${CUA_DRIVER_VERSION}`,
      checkPermissions: async () => ({
        platform: 'win32',
        accessibility: 'not_applicable',
        screenRecording: 'not_applicable',
        uiAutomationReady: true,
        ready: true
      }),
      requestPermission: async (pane) => {
        calls.push(`request:${pane}`)
        return {
          platform: 'win32',
          accessibility: 'not_applicable',
          screenRecording: 'not_applicable',
          uiAutomationReady: true,
          ready: true
        }
      },
      resetMacPermission: async (pane, bundleId) => {
        calls.push(`reset:${pane}:${bundleId}`)
      },
      detectSystem: async () => ({ found: false }),
      probeSelfTest: async ({ executablePath }) => ({
        ok: true,
        checkedAt: '2026-12-15T00:00:00.000Z',
        executablePath,
        accessibility: true,
        screenRecording: true,
        screenRecordingNeedsRestart: false,
        appCount: 42,
        message: 'ok'
      })
    })

    await svc.install()
    await svc.requestPermission('accessibility')
    await svc.resetMacPermission('accessibility')
    expect(calls).toEqual([
      'request:accessibility',
      `reset:accessibility:${MAC_PACKAGE_BUNDLE_ID}`,
      'request:accessibility'
    ])

    const selfTest = await svc.runSelfTest()
    expect(selfTest.ok).toBe(true)
    expect(selfTest.appCount).toBe(42)

    const completed = await svc.completeSetup()
    expect(completed.ok).toBe(true)
    expect(completed.status.enabled).toBe(true)
    expect(completed.status.executionMode).toBe('act')
    expect(completed.status.deliveryPreference).toBe('foreground')
    expect(completed.status.state).toBe('ready')

    // Explicit user preference for smart_background is preserved across subsequent diagnose() calls
    const explicitBg = await svc.configure({
      enabled: true,
      executionMode: 'act',
      deliveryPreference: 'smart_background',
      showVisualOverlay: true,
      showLivePreview: true,
      blockedAppIds: [],
      expectedRevision: completed.status.revision
    })
    expect(explicitBg.status.deliveryPreference).toBe('smart_background')
    expect((await svc.diagnose()).status.deliveryPreference).toBe('smart_background')

    // Drag target meta resolves non-darwin gracefully
    const nonMacMeta = resolveMacDragTargetMeta('win32', 'managed', { found: false })
    expect(nonMacMeta.supported).toBe(false)
    expect(nonMacMeta.bundleId).toBe(MAC_PACKAGE_BUNDLE_ID)
  })

  it('uses bundled MIT sidecar out of the box without downloading and pre-enables before relaunch', async () => {
    const dir = makeTempDir()
    const fakeBin = join(dir, 'cua-driver')
    writeFileSync(fakeBin, Buffer.from('BUNDLED-CUA-DRIVER'))
    const fakeHash = createHash('sha256').update(Buffer.from('BUNDLED-CUA-DRIVER')).digest('hex')
    let relaunched = false

    const winSvc = new ManagedCuaDriverService({
      root: makeTempDir(),
      target: { platform: 'win32', arch: 'x64' },
      resolveBundled: () => ({ executablePath: fakeBin, executableHash: fakeHash, version: CUA_DRIVER_VERSION }),
      checkPermissions: async () => ({
        platform: 'win32',
        accessibility: 'not_applicable',
        screenRecording: 'not_applicable',
        uiAutomationReady: true,
        ready: true
      }),
      detectSystem: async () => ({ found: false })
    })
    const winDiag = await winSvc.diagnose()
    expect(winDiag.status.state).toBe('ready')
    expect(winDiag.status.enabled).toBe(true)
    expect(winDiag.status.executionMode).toBe('act')
    expect(winDiag.status.executablePath).toBe(fakeBin)

    const macSvc = new ManagedCuaDriverService({
      root: makeTempDir(),
      target: { platform: 'darwin', arch: 'arm64' },
      resolveBundled: () => ({ executablePath: fakeBin, executableHash: fakeHash, version: CUA_DRIVER_VERSION }),
      checkPermissions: async () => ({
        platform: 'darwin',
        accessibility: 'granted',
        screenRecording: 'denied',
        uiAutomationReady: true,
        ready: false
      }),
      relaunchApp: async () => { relaunched = true },
      detectSystem: async () => ({ found: false })
    })
    const macDiag = await macSvc.diagnose()
    expect(macDiag.status.state).toBe('needs_permissions')
    expect(macDiag.status.executablePath).toBe(fakeBin)

    await macSvc.relaunchForPermissions()
    expect(relaunched).toBe(true)
    const afterRelaunchConfig = await macSvc.diagnose()
    expect(afterRelaunchConfig.status.enabled).toBe(true)
    expect(afterRelaunchConfig.status.executionMode).toBe('act')

    // On macOS when permissions are ALREADY granted and user hasn't opted out, bundled driver auto-enables cleanly without wizard friction.
    const macReadySvc = new ManagedCuaDriverService({
      root: makeTempDir(),
      target: { platform: 'darwin', arch: 'arm64' },
      resolveBundled: () => ({ executablePath: fakeBin, executableHash: fakeHash, version: CUA_DRIVER_VERSION }),
      checkPermissions: async () => ({
        platform: 'darwin',
        accessibility: 'granted',
        screenRecording: 'granted',
        uiAutomationReady: true,
        ready: true
      }),
      detectSystem: async () => ({ found: false })
    })
    const autoReady = await macReadySvc.diagnose()
    expect(autoReady.status.state).toBe('ready')
    expect(autoReady.status.enabled).toBe(true)
    expect(autoReady.status.userDisabled).toBe(false)

    // Explicit user toggle OFF sets userDisabled=true and diagnose() respects it.
    const disabled = await macReadySvc.configure({
      enabled: false,
      executionMode: 'act',
      deliveryPreference: 'smart_background',
      showVisualOverlay: true,
      showLivePreview: true,
      blockedAppIds: [],
      expectedRevision: autoReady.status.revision
    })
    expect(disabled.status.enabled).toBe(false)
    expect(disabled.status.userDisabled).toBe(true)
    expect(disabled.status.state).toBe('disabled')
    const rediagnosed = await macReadySvc.diagnose()
    expect(rediagnosed.status.enabled).toBe(false)
    expect(rediagnosed.status.state).toBe('disabled')

    // Legacy persisted config with enabled=false & checkedAt set (even without userDisabled=true) must NOT be flipped back ON.
    const legacyDir = makeTempDir()
    writeFileSync(
      join(legacyDir, 'connection.json'),
      JSON.stringify({
        enabled: false,
        userDisabled: false,
        source: 'managed',
        executionMode: 'observe',
        deliveryPreference: 'foreground',
        state: 'disabled',
        revision: 0,
        checkedAt: '2026-12-01T00:00:00.000Z'
      }),
      'utf8'
    )
    const legacySvc = new ManagedCuaDriverService({
      root: legacyDir,
      target: { platform: 'win32', arch: 'x64' },
      resolveBundled: () => ({ executablePath: fakeBin, executableHash: fakeHash, version: CUA_DRIVER_VERSION }),
      checkPermissions: async () => ({
        platform: 'win32',
        accessibility: 'not_applicable',
        screenRecording: 'not_applicable',
        uiAutomationReady: true,
        ready: true
      }),
      detectSystem: async () => ({ found: false })
    })
    const legacyDiag = await legacySvc.diagnose()
    expect(legacyDiag.status.enabled).toBe(false)
    expect(legacyDiag.status.state).toBe('disabled')
  })

  it('omits macOS-only probe_direct_capture from Windows check_permissions self-test args and uses fast live Win32 probes', () => {
    expect(buildSelfTestCheckPermissionsArgs('win32')).toEqual({ prompt: false })
    expect(buildSelfTestCheckPermissionsArgs('darwin')).toEqual({ prompt: false, probe_direct_capture: false })
    expect(buildSelfTestPlan('win32')).toEqual({
      runCheckPermissions: false,
      listMethod: 'list_windows',
      probeScreenSize: true,
      probeDesktopCapture: true
    })
    expect(buildSelfTestPlan('darwin')).toEqual({
      runCheckPermissions: true,
      listMethod: 'list_apps',
      probeScreenSize: false,
      probeDesktopCapture: false
    })
    expect(buildSelfTestMcpArgs({ platform: 'win32', source: 'managed', bundleId: 'com.test' }))
      .toEqual(['mcp', '--legacy-mcp'])
    expect(buildSelfTestMcpArgs({ platform: 'linux', source: 'system', bundleId: 'com.test', version: '0.83.0' }))
      .toEqual(['mcp', '--legacy-mcp'])
    expect(buildSelfTestMcpArgs({ platform: 'win32', source: 'system', bundleId: 'com.test', version: '0.76.1' }))
      .toEqual(['mcp'])
    expect(buildSelfTestMcpArgs({ platform: 'darwin', source: 'managed', bundleId: 'com.test' }))
      .toEqual(['mcp', '--direct', '--embedded', '--host-bundle-id', 'com.test'])
  })
})
