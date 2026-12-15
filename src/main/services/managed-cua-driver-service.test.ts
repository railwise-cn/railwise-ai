import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { afterEach, describe, expect, it } from 'vitest'
import { ManagedCuaDriverService, CUA_DRIVER_VERSION } from './managed-cua-driver-service'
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
})
