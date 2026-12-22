import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import JSZip from 'jszip'
import type { McpServerConfigV2 } from '../../shared/agent-workbench'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { InstalledPackageV1, MarketplacePackageV1 } from '../../shared/marketplace'
import { activatePluginPackage, verifiedMirroredNpmMcp, verifiedOfficialDoclingStdioLaunch } from './plugin-activation-service'
import { MARKETPLACE_MIRROR_RECEIPT, materializeMarketplaceMirror, type MirroredPackage } from './marketplace-mirror'
import { inspectPackageDirectory, marketplacePackageReviewSha256 } from './package-installation-service'
import { MANAGED_PYTHON_VERSION, MANAGED_UV_VERSION } from './managed-uv-runtime-service'
import { getOfficialMarketplaceCatalog } from './official-marketplace-catalog'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function fixture(): Promise<{ item: MarketplacePackageV1; installed: InstalledPackageV1 }> {
  const root = await mkdtemp(join(tmpdir(), 'workwise-plugin-activation-'))
  roots.push(root)
  const packageRoot = join(root, 'node_modules', '@example', 'server')
  await mkdir(join(packageRoot, 'dist'), { recursive: true })
  await writeFile(join(packageRoot, 'package.json'), JSON.stringify({
    name: '@example/server',
    version: '1.2.3',
    bin: { 'example-mcp': 'dist/server.js' }
  }))
  await writeFile(join(packageRoot, 'dist', 'server.js'), 'console.log("ready")\n')
  const source = {
    id: 'source-1',
    catalogSourceId: 'official',
    kind: 'npm' as const,
    location: 'https://www.npmjs.com/package/@example/server',
    packageName: '@example/server',
    version: '1.2.3',
    resolvedRef: '1.2.3',
    digest: { algorithm: 'sha512-sri' as const, value: 'sha512-dGVzdA==' }
  }
  const item: MarketplacePackageV1 = {
    schemaVersion: 1,
    id: 'example-server',
    name: 'Example Server',
    summary: 'Activation fixture.',
    tier: 'recommended',
    version: '1.2.3',
    publisher: { id: 'example', name: 'Example', verified: true },
    license: 'MIT',
    source,
    sources: [source],
    components: [{
      id: 'example-mcp',
      name: 'Example MCP',
      type: 'mcp',
      sourceId: source.id,
      runtime: {
        kind: 'npm',
        packageName: source.packageName,
        version: source.version,
        executable: 'example-mcp',
        args: ['--root', '${workspaceRoot}'],
        install: { strategy: 'managed-download', verify: 'sri-before-activation', digestSource: 'component-source' }
      }
    }],
    permissions: [{
      id: 'filesystem.read',
      kind: 'filesystem',
      access: 'read',
      default: 'review',
      reviewRequired: true,
      description: 'Read workspace files.'
    }],
    auth: { type: 'token', provider: 'example', environmentVariables: ['EXAMPLE_TOKEN'] },
    licenseEvidence: [],
    dependencies: [],
    updatePolicy: { strategy: 'pinned', channel: 'stable', allowMajor: false },
    compatibility: { workwise: '>=0.3.5', platforms: ['darwin', 'win32', 'linux'], architectures: ['arm64', 'x64'] },
    availability: { status: 'available' },
    installation: { mode: 'direct-mirror', installedByDefault: false, reinstallable: true }
  }
  const installed: InstalledPackageV1 = {
    schemaVersion: 1,
    packageId: item.id,
    version: item.version,
    license: item.license,
    reviewSha256: 'a'.repeat(64),
    source,
    sources: [source],
    components: [{ componentId: 'example-mcp', sourceId: source.id }],
    scope: 'workspace',
    workspaceRoot: '/tmp/workspace',
    artifact: { sha256: 'b'.repeat(64), location: root, fileCount: 2, totalBytes: 20 },
    permissions: [{ permissionId: 'filesystem.read', decision: 'granted' }],
    timestamps: { installedAt: '2026-08-08T00:00:00.000Z' },
    updatePolicy: item.updatePolicy,
    rollback: { available: false },
    health: { status: 'healthy' }
  }
  return { item, installed }
}

async function doclingFixture() {
  const { installed } = await fixture()
  const item = getOfficialMarketplaceCatalog().find(entry => entry.id === 'docling-mcp')!
  const [component] = item.components
  if (component.type !== 'mcp' || component.runtime.kind !== 'uv') throw new Error('Invalid Docling fixture')
  const { runtime } = component
  Object.assign(installed, {
    packageId: item.id,
    version: item.version,
    license: item.license,
    reviewSha256: marketplacePackageReviewSha256(item),
    source: item.source,
    sources: item.sources,
    components: [{ componentId: component.id, sourceId: item.source.id }],
    scope: 'user',
    workspaceRoot: undefined,
    permissions: item.permissions.map(permission => ({ permissionId: permission.id, decision: 'granted' }))
  })
  const pythonRoot = join(installed.artifact.location, 'python')
  const pythonPath = join(pythonRoot, process.platform === 'win32' ? 'python.exe' : 'python')
  const launcher = join(installed.artifact.location, 'workwise-python-launcher.py')
  const siteDirectory = 'site-packages 中文'
  const sitePackages = join(installed.artifact.location, siteDirectory)
  const lock = `${runtime.packageName}==${runtime.version} --hash=sha256:${runtime.install.digest.value}\n`
  await mkdir(pythonRoot, { recursive: true })
  await mkdir(sitePackages, { recursive: true })
  await writeFile(pythonPath, 'python')
  await writeFile(launcher, 'print("launcher")\n')
  await writeFile(join(installed.artifact.location, 'requirements.lock'), lock)
  await writeFile(join(installed.artifact.location, 'workwise-python-runtime.json'), JSON.stringify({
    schema: 'workwise.python-runtime',
    version: 1,
    packageName: runtime.packageName,
    packageVersion: runtime.version,
    entrypoints: [runtime.executable],
    sitePackages: siteDirectory,
    lockSha256: createHash('sha256').update(lock).digest('hex'),
    uvVersion: MANAGED_UV_VERSION,
    pythonVersion: MANAGED_PYTHON_VERSION,
    wheel: { sha256: runtime.install.digest.value }
  }))
  const command = await realpath(pythonPath)
  const args = ['-I', await realpath(launcher), await realpath(sitePackages), runtime.packageName, runtime.executable, ...runtime.args]
  const legacyArgs = ['-I', await realpath(launcher), await realpath(sitePackages), runtime.packageName, runtime.executable]
  return { item, installed, component, command, args, legacyArgs, pythonRoot }
}

async function convertDoclingFixtureToLegacy(installed: InstalledPackageV1) {
  const wheelSha256 = '595da70b9de2265f1f14e575fad65ff4213c5c7e2dbb255184d606505fa49f23'
  const lockPath = join(installed.artifact.location, 'requirements.lock')
  const lock = `docling-mcp==3.0.0 --hash=sha256:${wheelSha256}\n`
  const metadataPath = join(installed.artifact.location, 'workwise-python-runtime.json')
  const metadata = JSON.parse(await readFile(metadataPath, 'utf8'))
  metadata.packageVersion = '3.0.0'
  metadata.lockSha256 = createHash('sha256').update(lock).digest('hex')
  metadata.wheel.sha256 = wheelSha256
  await writeFile(lockPath, lock)
  await writeFile(metadataPath, JSON.stringify(metadata))
}

describe('activatePluginPackage', () => {
  it('reports removed MCP components when an update now contains only Skills', async () => {
    const { item, installed } = await fixture()
    installed.rollback = { ...installed, available: true }
    const priorComponent = item.components[0]!
    item.components = [{ ...priorComponent, type: 'skill', runtime: { kind: 'system', provider: 'fixture', capability: 'skill' }, skillNames: ['replacement-skill'] }]
    const previous = { id: 'example-mcp', source: 'managed-tool', enabled: true, revision: 3 }
    const untouched = { id: 'user-server', source: 'user', enabled: true, revision: 2 }
    const save = vi.fn(async ({ config }) => ({ ...config, revision: 4 }))
    const result = await activatePluginPackage({ item, installed, workspaceRoot: '/tmp/workspace',
      mcpConfigService: { list: async () => [previous, untouched], save } as never, idempotencyKey: 'replace-with-skill' })
    expect(result).toEqual({ mcpChanged: true })
    expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      config: { ...previous, enabled: false }, expectedRevision: 3
    }))
    expect(previous.enabled).toBe(true)
    expect(untouched.enabled).toBe(true)
  })

  it('activates verified npm entrypoints in MCP V2 without shell command strings', async () => {
    const { item, installed } = await fixture()
    const save = vi.fn(async ({ config }) => ({ ...config, revision: 1 }))
    const mcpConfigService = { list: vi.fn(async () => []), save }

    await activatePluginPackage({
      item,
      installed,
      workspaceRoot: '/tmp/workspace',
      mcpConfigService: mcpConfigService as never,
      idempotencyKey: 'activate-example'
    })

    expect(save).toHaveBeenCalledWith(expect.objectContaining({
      config: expect.objectContaining({
        id: 'example-mcp',
        transport: 'stdio',
        command: process.platform === 'win32' ? 'node.exe' : 'node',
        args: [expect.stringMatching(/dist[/\\]server\.js$/), '--root', '/tmp/workspace'],
        credentialEnvironmentVariables: ['EXAMPLE_TOKEN'],
        enabled: true
      })
    }))
  })

  it('permits the packaged Node runtime only for the exact sealed mirror, scope and launch', async () => {
    const { item, installed } = await fixture()
    item.source.catalogSourceId = 'workwise-official'
    installed.reviewSha256 = marketplacePackageReviewSha256(item)
    const directory = await mkdtemp(join(tmpdir(), 'railwise-verified-mcp-'))
    roots.push(directory)
    const zip = new JSZip()
    zip.file('node_modules/@example/server/package.json', JSON.stringify({ bin: { 'example-mcp': 'dist/server.js' } }))
    zip.file('node_modules/@example/server/dist/server.js', 'console.log("verified")\n')
    const bytes = await zip.generateAsync({ type: 'nodebuffer' })
    const record: MirroredPackage = {
      packageId: item.id,
      reviewSha256: installed.reviewSha256,
      platform: process.platform,
      arch: process.arch,
      parts: [{ sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length }]
    }
    await materializeMarketplaceMirror(item, record, directory, async () => new Response(new Uint8Array(bytes)))
    const sealed = await inspectPackageDirectory(directory)
    installed.artifact = { location: directory, sha256: sealed.sha256, fileCount: sealed.fileCount, totalBytes: sealed.totalBytes }
    const entry = await realpath(join(directory, 'node_modules/@example/server/dist/server.js'))
    const server: McpServerConfigV2 = {
      id: 'example-mcp', name: 'Example MCP', source: 'managed-tool', transport: 'stdio',
      scope: 'workspace', workspaceRoot: '/tmp/workspace', command: process.platform === 'win32' ? 'node.exe' : 'node',
      args: [entry, '--root', '/tmp/workspace'], enabled: true, revision: 1, timeoutMs: 30_000, toolPolicy: {},
      credentialEnvironmentVariables: ['EXAMPLE_TOKEN']
    }
    const options = { catalog: [item], installed: { get: async () => installed }, mirrorFor: () => record }
    await expect(verifiedMirroredNpmMcp(server, options)).resolves.toBe(true)
    await expect(verifiedMirroredNpmMcp({ ...server, source: 'user' }, options)).resolves.toBe(false)
    await expect(verifiedMirroredNpmMcp({ ...server, workspaceRoot: '/another-project' }, options)).resolves.toBe(false)
    await expect(verifiedMirroredNpmMcp({ ...server, args: [entry, '--override-configuration'] }, options)).resolves.toBe(false)
    await expect(verifiedMirroredNpmMcp({ ...server, credentialEnvironmentVariables: ['NODE_OPTIONS'] }, options)).resolves.toBe(false)
    await writeFile(entry, 'console.log("changed package")\n')
    await expect(verifiedMirroredNpmMcp(server, options)).resolves.toBe(false)
    await writeFile(entry, 'console.log("verified")\n')
    await rm(join(directory, MARKETPLACE_MIRROR_RECEIPT))
    await expect(verifiedMirroredNpmMcp(server, options)).resolves.toBe(false)
  })

  it('keeps the MCP server disabled when a declared permission is denied', async () => {
    const { item, installed } = await fixture()
    installed.permissions = [{ permissionId: 'filesystem.read', decision: 'denied' }]
    const save = vi.fn(async ({ config }) => ({ ...config, revision: 1 }))

    await activatePluginPackage({
      item,
      installed,
      workspaceRoot: '/tmp/workspace',
      mcpConfigService: { list: vi.fn(async () => []), save } as never,
      idempotencyKey: 'activate-denied'
    })

    expect(save).toHaveBeenCalledWith(expect.objectContaining({
      config: expect.objectContaining({ enabled: false })
    }))
  })

  it('does not overwrite a user-owned MCP server with the same component ID', async () => {
    const { item, installed } = await fixture()
    const existing = {
      id: 'example-mcp',
      name: 'User server',
      scope: 'workspace',
      workspaceRoot: '/tmp/workspace',
      transport: 'stdio',
      command: 'user-command',
      args: [],
      timeoutMs: 30_000,
      source: 'user',
      toolPolicy: {},
      enabled: true,
      revision: 2
    }
    const save = vi.fn()

    await expect(activatePluginPackage({
      item,
      installed,
      workspaceRoot: '/tmp/workspace',
      mcpConfigService: { list: vi.fn(async () => [existing]), save } as never,
      idempotencyKey: 'activate-collision'
    })).rejects.toThrow(/existing user server/i)
    expect(save).not.toHaveBeenCalled()
  })

  it('disables newly written MCP configs when a later activation write fails', async () => {
    const { item, installed } = await fixture()
    item.components.push({
      ...item.components[0]!,
      id: 'second-mcp',
      name: 'Second MCP'
    })
    installed.components.push({ componentId: 'second-mcp', sourceId: item.source.id })
    const save = vi.fn(async (request: {
      config: { id: string; enabled: boolean }
      expectedRevision: number
    }) => {
      if (request.config.id === 'second-mcp') throw new Error('manifest write failed')
      return { ...request.config, revision: request.expectedRevision + 1 }
    })

    await expect(activatePluginPackage({
      item,
      installed,
      workspaceRoot: '/tmp/workspace',
      mcpConfigService: { list: vi.fn(async () => []), save } as never,
      idempotencyKey: 'activate-transaction'
    })).rejects.toThrow(/manifest write failed/i)

    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({
      config: expect.objectContaining({ id: 'example-mcp', enabled: false }),
      expectedRevision: 1,
      idempotencyKey: 'activate-transaction:compensate:0:example-mcp'
    }))
  })

  it('disables managed MCP components removed by an update or rollback', async () => {
    const { item, installed } = await fixture()
    installed.rollback = {
      available: true,
      version: '1.1.0',
      license: 'MIT',
      reviewSha256: 'c'.repeat(64),
      source: installed.source,
      sources: installed.sources,
      components: [{ componentId: 'removed-mcp', sourceId: installed.source.id }],
      artifact: installed.artifact,
      permissions: installed.permissions,
      updatePolicy: installed.updatePolicy,
      health: { status: 'healthy' }
    }
    const removedServer = {
      id: 'removed-mcp',
      name: 'Removed MCP',
      scope: 'workspace',
      workspaceRoot: '/tmp/workspace',
      transport: 'stdio',
      command: 'node',
      args: ['/tmp/removed.js'],
      timeoutMs: 30_000,
      source: 'managed-tool',
      toolPolicy: {},
      enabled: true,
      revision: 3
    }
    const save = vi.fn(async ({ config }) => ({ ...config, revision: 4 }))

    await activatePluginPackage({
      item,
      installed,
      workspaceRoot: '/tmp/workspace',
      mcpConfigService: { list: vi.fn(async () => [removedServer]), save } as never,
      idempotencyKey: 'activate-with-removed-component'
    })

    expect(save).toHaveBeenCalledWith(expect.objectContaining({
      config: expect.objectContaining({ id: 'removed-mcp', enabled: false }),
      expectedRevision: 3,
      idempotencyKey: 'activate-with-removed-component:disable:removed-mcp'
    }))
  })

  it('activates a verified PyPI entry point through its isolated Python environment', async () => {
    const { item, installed } = await fixture()
    const source = {
      id: 'python-source',
      catalogSourceId: 'official',
      kind: 'pypi' as const,
      location: 'https://pypi.org/project/example-python/1.2.3/',
      packageName: 'example-python',
      version: '1.2.3',
      resolvedRef: '1.2.3',
      digest: { algorithm: 'sha256' as const, value: 'c'.repeat(64) }
    }
    item.source = source
    item.sources = [source]
    item.components = [{
      id: 'example-python-mcp',
      name: 'Example Python MCP',
      type: 'mcp',
      sourceId: source.id,
      runtime: {
        kind: 'uv',
        packageName: source.packageName,
        version: source.version,
        executable: 'example-python-mcp',
        args: ['--root', '${workspaceRoot}'],
        install: {
          strategy: 'managed-wheel',
          verify: 'sha256-before-activation',
          digest: source.digest
        }
      }
    }]
    installed.source = source
    installed.sources = [source]
    installed.components = [{ componentId: 'example-python-mcp', sourceId: source.id }]
    const python = join(installed.artifact.location, 'managed-python')
    const sitePackages = process.platform === 'win32'
      ? join(installed.artifact.location, '.venv', 'Lib', 'site-packages')
      : join(installed.artifact.location, '.venv', 'lib', 'python3.12', 'site-packages')
    await mkdir(sitePackages, { recursive: true })
    await writeFile(python, 'python')
    await writeFile(join(installed.artifact.location, 'workwise-python-launcher.py'), 'print("launcher")\n')
    const lock = `example-python==1.2.3 --hash=sha256:${source.digest.value}\n`
    await writeFile(join(installed.artifact.location, 'requirements.lock'), lock)
    await writeFile(join(installed.artifact.location, 'workwise-python-runtime.json'), JSON.stringify({
      schema: 'workwise.python-runtime',
      version: 1,
      packageName: source.packageName,
      packageVersion: source.version,
      entrypoints: ['example-python-mcp'],
      uvVersion: MANAGED_UV_VERSION,
      pythonVersion: '3.12.12',
      wheel: { sha256: source.digest.value },
      sitePackages: process.platform === 'win32'
        ? '.venv/Lib/site-packages'
        : '.venv/lib/python3.12/site-packages',
      lockSha256: createHash('sha256').update(lock).digest('hex')
    }))
    const save = vi.fn(async ({ config }) => ({ ...config, revision: 1 }))

    await activatePluginPackage({
      item,
      installed,
      workspaceRoot: '/tmp/workspace',
      mcpConfigService: { list: vi.fn(async () => []), save } as never,
      managedUvRuntime: { ensure: async () => ({
        uvPath: python,
        uvVersion: MANAGED_UV_VERSION,
        pythonPath: python,
        pythonVersion: '3.12.12',
        cacheDirectory: join(installed.artifact.location, 'cache'),
        pythonInstallDirectory: join(installed.artifact.location, 'python')
      }) },
      idempotencyKey: 'activate-python'
    })

    expect(save).toHaveBeenCalledWith(expect.objectContaining({
      config: expect.objectContaining({
        id: 'example-python-mcp',
        command: await realpath(python),
        args: [
          '-I',
          expect.stringMatching(/workwise-python-launcher\.py$/),
          await realpath(sitePackages),
          'example-python',
          'example-python-mcp',
          '--root',
          '/tmp/workspace'
        ]
      })
    }))
  })

  it('activates the current official Docling package on stdio', async () => {
    const { item, installed, component, command, args, pythonRoot } = await doclingFixture()
    const save = vi.fn(async ({ config }) => ({ ...config, revision: 1 }))

    await activatePluginPackage({
      item,
      installed,
      mcpConfigService: { list: vi.fn(async () => []), save } as never,
      managedUvRuntime: { ensure: async () => ({
        uvPath: command,
        uvVersion: MANAGED_UV_VERSION,
        pythonPath: command,
        pythonVersion: MANAGED_PYTHON_VERSION,
        cacheDirectory: installed.artifact.location,
        pythonInstallDirectory: pythonRoot
      }) },
      idempotencyKey: 'activate-official-docling'
    })

    expect(save).toHaveBeenCalledWith(expect.objectContaining({
      config: expect.objectContaining({
        id: component.id,
        transport: 'stdio',
        command,
        args,
        enabled: true
      })
    }))
  })

  it('allows extra startup time only for verified official Docling launches and fixes the legacy argv', async () => {
    const { installed, component, command, args, legacyArgs, pythonRoot } = await doclingFixture()
    const server: McpServerConfigV2 = {
      id: component.id, name: component.name, scope: 'global', transport: 'stdio',
      command, args, source: 'managed-tool', timeoutMs: 30_000, toolPolicy: {}, enabled: true, revision: 1
    }
    const options = { installed: { get: vi.fn().mockResolvedValue(installed) }, pythonRoot, platform: 'darwin' as const }
    const projected = { args, startupTimeoutMs: 40_000 }

    await expect(verifiedOfficialDoclingStdioLaunch({ ...server, args: projected.args }, options)).resolves.toEqual(projected)
    await expect(verifiedOfficialDoclingStdioLaunch(server, options)).resolves.toEqual(projected)
    // Review digest in the shipped 0.5.7 and the first 0.5.8 candidate.
    installed.version = '3.0.0'
    installed.reviewSha256 = '18b946ed1f56344e58d168890fae10d1fdeaff8ee6dd763c34a5c1cd30414f99'
    await convertDoclingFixtureToLegacy(installed)
    const legacyServer = { ...server, args: legacyArgs }
    await expect(verifiedOfficialDoclingStdioLaunch(legacyServer, options)).resolves.toEqual({
      args: [...legacyArgs, '--transport', 'stdio'], startupTimeoutMs: 40_000
    })
    expect(legacyServer.args).toEqual(legacyArgs)
    await expect(verifiedOfficialDoclingStdioLaunch({ ...server, source: 'user' }, options)).resolves.toBeUndefined()
    await expect(verifiedOfficialDoclingStdioLaunch({ ...server, args: [...args, '--transport', 'streamable-http'] }, options)).resolves.toBeUndefined()
    await expect(verifiedOfficialDoclingStdioLaunch({ ...server, args: [args[0], 'other-launcher.py', ...args.slice(2)] }, options)).resolves.toBeUndefined()
    installed.permissions = []
    await expect(verifiedOfficialDoclingStdioLaunch(server, options)).resolves.toBeUndefined()
  })

  it('initializes only the verified Windows Docling pywin32 paths and preserves the saved launch', async () => {
    const { installed, component, command, args, legacyArgs, pythonRoot } = await doclingFixture()
    const savedArgs = [...args]
    const server: McpServerConfigV2 = {
      id: component.id, name: component.name, scope: 'global', transport: 'stdio',
      command, args: savedArgs, source: 'managed-tool', timeoutMs: 30_000, toolPolicy: {}, enabled: true, revision: 1
    }
    const options = { installed: { get: vi.fn().mockResolvedValue(installed) }, pythonRoot, platform: 'win32' as const }
    const sitePackages = args[2]
    await expect(verifiedOfficialDoclingStdioLaunch(server, options)).resolves.toBeUndefined()
    for (const directory of ['win32/lib', 'pythonwin', 'pywin32_system32']) {
      await mkdir(join(sitePackages, directory), { recursive: true })
    }
    await writeFile(join(sitePackages, 'win32', 'lib', 'pywin32_bootstrap.py'), '# pywin32 fixture\n')

    const launch = await verifiedOfficialDoclingStdioLaunch(server, options)
    expect(launch?.startupTimeoutMs).toBe(40_000)
    expect(launch?.args.slice(0, 2)).toEqual(['-I', '-c'])
    expect(launch?.args[2]).toContain('["win32","win32/lib","pythonwin"]')
    expect(launch?.args[2]).toContain('runpy.run_path(str(site_packages / "win32/lib/pywin32_bootstrap.py"))')
    expect(launch?.args[2]).not.toContain('addsitedir')
    expect(launch?.args.slice(3, 5)).toEqual(savedArgs.slice(1, 3).map(path => win32.toNamespacedPath(path)))
    expect(launch?.args.slice(5)).toEqual(savedArgs.slice(3))
    expect(server.args).toEqual(args)

    await expect(verifiedOfficialDoclingStdioLaunch({ ...server, source: 'user' }, options)).resolves.toBeUndefined()
    await expect(verifiedOfficialDoclingStdioLaunch({ ...server, args: [...args, '--transport', 'streamable-http'] }, options)).resolves.toBeUndefined()
    installed.version = '3.0.0'
    installed.reviewSha256 = '18b946ed1f56344e58d168890fae10d1fdeaff8ee6dd763c34a5c1cd30414f99'
    await convertDoclingFixtureToLegacy(installed)
    await expect(verifiedOfficialDoclingStdioLaunch({ ...server, args: legacyArgs }, options)).resolves.toEqual(launch)
  })

  it('activates MCPB uv packages only through the pinned managed runtime', async () => {
    const { item, installed } = await fixture()
    const entrypoint = join(installed.artifact.location, 'server', 'main.py')
    const uvPath = join(installed.artifact.location, 'managed-runtime', process.platform === 'win32' ? 'uv.exe' : 'uv')
    const pythonPath = join(installed.artifact.location, 'managed-runtime', process.platform === 'win32' ? 'python.exe' : 'python')
    const cacheDirectory = join(installed.artifact.location, 'managed-cache')
    await mkdir(join(entrypoint, '..'), { recursive: true })
    await mkdir(join(uvPath, '..'), { recursive: true })
    await mkdir(cacheDirectory, { recursive: true })
    await writeFile(entrypoint, 'print("ready")\n')
    await writeFile(join(installed.artifact.location, 'pyproject.toml'), '[project]\nname = "example"\nversion = "1.0.0"\n')
    await writeFile(join(installed.artifact.location, 'uv.lock'), 'version = 1\nrevision = 1\nrequires-python = ">=3.12"\n')
    await writeFile(uvPath, 'managed uv')
    await writeFile(pythonPath, 'managed python')
    item.components = [{
      id: 'example-uv-mcp',
      name: 'Example uv MCP',
      type: 'mcp',
      sourceId: item.source.id,
      runtime: {
        kind: 'bundled',
        entrypoint: 'server/main.py',
        executable: 'uv',
        args: ['run', '${__dirname}/server/main.py', '--workspace', '${workspaceRoot}'],
        managedRuntime: 'uv'
      }
    }]
    installed.components = [{ componentId: 'example-uv-mcp', sourceId: item.source.id }]
    const ensure = vi.fn(async () => ({
      uvPath,
      uvVersion: MANAGED_UV_VERSION,
      pythonPath,
      pythonVersion: '3.12.12',
      cacheDirectory,
      pythonInstallDirectory: join(installed.artifact.location, 'managed-python')
    }))
    const save = vi.fn(async ({ config }) => ({ ...config, revision: 1 }))

    await activatePluginPackage({
      item,
      installed,
      workspaceRoot: '/tmp/workspace',
      mcpConfigService: { list: vi.fn(async () => []), save } as never,
      managedUvRuntime: { ensure },
      idempotencyKey: 'activate-mcpb-uv'
    })

    expect(ensure).toHaveBeenCalledOnce()
    expect(save).toHaveBeenCalledWith(expect.objectContaining({
      config: expect.objectContaining({
        command: await realpath(uvPath),
        args: [
          '--cache-dir', cacheDirectory,
          '--managed-python',
          '--no-python-downloads',
          '--no-progress',
          '--directory', await realpath(installed.artifact.location),
          '--no-config',
          'run',
          '--locked',
          '--isolated',
          '--no-env-file',
          '--no-editable',
          '--python', pythonPath,
          await realpath(entrypoint),
          '--workspace',
          '/tmp/workspace'
        ]
      })
    }))
    expect(save.mock.calls[0]?.[0].config.command).not.toBe('uv')
  })
})
