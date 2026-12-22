import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MARKETPLACE_MIRROR_BASE, marketplaceMirrorPath, materializeMarketplaceMirror, mirrorRecordFor } from './marketplace-mirror'
import { extractPluginArchive } from './plugin-archive-security'
import { getOfficialMarketplaceCatalog } from './official-marketplace-catalog'
import { marketplacePackageReviewSha256, PackageInstallationService } from './package-installation-service'
import { materializeCatalogPackage, PluginManagementService } from './plugin-management-service'
import type { MarketplacePackageV1 } from '../../shared/marketplace'
import { SkillRuntime } from '../../../kun/src/skills/skill-runtime'
import { declaredMarketplaceSkills, marketplaceSkillReadiness } from '../../shared/marketplace-skill-readiness'
import { marketplacePackageSkillRoots } from './skill-service'

const packageItem = getOfficialMarketplaceCatalog().find(item => item.id === 'diagram-design')!
const videoShotcraftItem = getOfficialMarketplaceCatalog().find(item => item.id === 'video-shotcraft')!
const SUPERPOWERS_PREVIOUS_COMMIT = '44c9b2d6e889982ac18c27d05a19fefe335194e1'
const temporary: string[] = []
afterEach(async () => {
  vi.unstubAllGlobals()
  await Promise.all(temporary.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

async function target() {
  const root = await mkdtemp(join(tmpdir(), 'marketplace-mirror-test-'))
  temporary.push(root)
  return join(root, 'package')
}

async function archive(path: string, content: string) {
  const bytes = await new JSZip().file(path, content).generateAsync({ type: 'nodebuffer' })
  return { bytes, part: { sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length } }
}

function previousSuperpowersItem(item: MarketplacePackageV1): MarketplacePackageV1 {
  return {
    ...item,
    version: `${SUPERPOWERS_PREVIOUS_COMMIT}-railwise.1`,
    source: { ...item.source, resolvedRef: SUPERPOWERS_PREVIOUS_COMMIT },
    sources: item.sources.map(source => ({ ...source, resolvedRef: SUPERPOWERS_PREVIOUS_COMMIT })),
    components: item.components.map(component => {
      if (component.id !== 'superpowers-skills' || component.type !== 'skill' || component.runtime.kind !== 'github') return component
      return {
        ...component,
        skillNames: ['using-superpowers'],
        runtime: { ...component.runtime, resolvedCommit: SUPERPOWERS_PREVIOUS_COMMIT }
      }
    })
  }
}

async function installedSkillIds(directory: string): Promise<string[]> {
  const roots = await marketplacePackageSkillRoots(directory)
  const diagnostics = (await SkillRuntime.create({ enabled: true, roots, legacySkillMd: true })).diagnostics()
  return diagnostics.skills.map(skill => skill.id).sort()
}

describe('official marketplace mirror', () => {
  it('assembles verified parts using only the first-party download host', async () => {
    const main = await archive('SKILL.md', '# Main Skill')
    const reference = await archive('references/guide.md', '# Reference')
    const record = { packageId: packageItem.id, reviewSha256: marketplacePackageReviewSha256(packageItem),
      platform: process.platform, arch: process.arch, parts: [main.part, reference.part] }
    const download = vi.fn(async (url: string | URL | Request) => {
      const part = [main, reference].find(file => url === `${MARKETPLACE_MIRROR_BASE}/${marketplaceMirrorPath(file.part.sha256)}`)
      if (!part) throw new Error('unexpected network request')
      return new Response(new Uint8Array(part.bytes))
    })
    const directory = await target()
    expect(mirrorRecordFor(packageItem, [record])).toBe(record)
    expect(mirrorRecordFor({ ...packageItem, version: 'other' }, [record])).toBeUndefined()
    await materializeMarketplaceMirror(packageItem, record, directory, download)
    expect(await readFile(join(directory, 'references', 'guide.md'), 'utf8')).toBe('# Reference')
    expect(download).toHaveBeenCalledTimes(2)
    expect(download.mock.calls[0]?.[0]).toContain('www.railwise.cn')
  })

  it('rejects modified bytes and duplicate paths across otherwise locked parts', async () => {
    const main = await archive('SKILL.md', '# Main')
    const duplicate = await archive('skill.md', '# Duplicate')
    const record = { packageId: packageItem.id, reviewSha256: marketplacePackageReviewSha256(packageItem),
      platform: process.platform, arch: process.arch, parts: [main.part, duplicate.part] }
    await expect(materializeMarketplaceMirror(packageItem, record, await target(), async () => new Response('modified')))
      .rejects.toThrow('SHA-256')
    let index = 0
    await expect(materializeMarketplaceMirror(packageItem, record, await target(), async () => new Response(new Uint8Array([main, duplicate][index++]!.bytes))))
      .rejects.toThrow('duplicate file')
  })

  it.each([['win32', 'x64'], ['darwin', 'arm64'], ['darwin', 'x64']] as const)(
    'uses the exact bundled Superpowers archive without network on %s %s',
    async (platform, arch) => {
      const item = getOfficialMarketplaceCatalog().find(entry => entry.id === 'superpowers')!
      const record = mirrorRecordFor(item, undefined, platform, arch)!
      const download = vi.fn<typeof fetch>(async () => { throw new Error('offline') })
      const directory = await target()
      await materializeMarketplaceMirror(item, record, directory, download)
      expect(download).not.toHaveBeenCalled()
      expect(await readFile(join(directory, 'LICENSE'), 'utf8')).toContain('MIT License')
      const roots = await marketplacePackageSkillRoots(directory)
      const skills = (await SkillRuntime.create({ enabled: true, roots, legacySkillMd: true })).diagnostics()
      expect(skills.skills).toHaveLength(15)
      expect(marketplaceSkillReadiness(skills, directory, declaredMarketplaceSkills(item.components, item)!)).toBe('loaded')
      const oldItem = previousSuperpowersItem(item)
      expect(marketplaceSkillReadiness(skills, directory, declaredMarketplaceSkills(oldItem.components, oldItem)!)).toBe('loaded')
    }
  )

  it('upgrades the actual previous Superpowers archive and restores its skills and workspace on rollback', async () => {
    const item = getOfficialMarketplaceCatalog().find(entry => entry.id === 'superpowers')!
    const oldItem = previousSuperpowersItem(item)
    const oldReview = marketplacePackageReviewSha256(oldItem)
    const record = mirrorRecordFor(item, undefined, 'win32', 'x64')!
    // Build a deterministic previous-version archive from the current bundled Superpowers offline ZIP
    // minus diagnosing-superpowers so upgrade/rollback exercises real on-disk skill reconciliation.
    const currentZip = await JSZip.loadAsync(
      await readFile(join(process.cwd(), 'src', 'asset', 'marketplace-offline', `${record.parts[0]!.sha256}.zip`))
    )
    for (const fileName of Object.keys(currentZip.files)) {
      if (fileName === 'diagnosing-superpowers/' || fileName.startsWith('diagnosing-superpowers/')) {
        currentZip.remove(fileName)
      }
    }
    const previousBytes = await currentZip.generateAsync({ type: 'nodebuffer' })
    const root = await target()
    const workspace = join(root, 'workspace')
    await mkdir(workspace, { recursive: true })
    await writeFile(join(workspace, 'existing.md'), 'Existing user file')
    const installations = new PackageInstallationService({ rootDirectory: join(root, 'plugin-data') })
    const service = new PluginManagementService({
      rootDirectory: join(root, 'imports'),
      installationService: installations,
      catalogMaterializer: async (candidate, directory) => {
        if (candidate.version === oldItem.version) {
          await extractPluginArchive(previousBytes, directory, { verifiedMirrorPart: true })
          return
        }
        await materializeMarketplaceMirror(candidate, record, directory, async () => {
          throw new Error('unexpected network')
        })
      }
    })
    const before = await service.prepareCatalogPackage(oldItem)
    const initial = await service.installPrepared({
      preparedId: before.id, reviewSha256: before.reviewSha256, expectedCurrentVersion: null,
      scope: 'workspace', workspaceRoot: workspace, permissions: [], idempotencyKey: 'before-declaration-upgrade'
    })
    const previousSkillIds = await installedSkillIds(initial.artifact.location)
    expect(previousSkillIds).toHaveLength(14)
    expect(previousSkillIds).not.toContain('diagnosing-superpowers')
    const after = await service.prepareCatalogPackage(item)
    const upgraded = await service.installPrepared({
      preparedId: after.id, reviewSha256: after.reviewSha256, expectedCurrentVersion: initial.version,
      scope: 'workspace', workspaceRoot: workspace, permissions: [], idempotencyKey: 'after-declaration-upgrade'
    })
    expect(upgraded).toMatchObject({
      scope: 'workspace', workspaceRoot: await realpath(workspace),
      permissions: initial.permissions, updatePolicy: initial.updatePolicy,
      rollback: { available: true, reviewSha256: before.reviewSha256, artifact: initial.artifact,
        permissions: initial.permissions, updatePolicy: initial.updatePolicy }
    })
    expect(upgraded.artifact.sha256).not.toBe(initial.artifact.sha256)
    const upgradedSkillIds = await installedSkillIds(upgraded.artifact.location)
    expect(upgradedSkillIds).toEqual([...previousSkillIds, 'diagnosing-superpowers'].sort())
    const reverted = await service.rollback({ packageId: item.id, expectedCurrentVersion: item.version, idempotencyKey: 'revert-declaration-upgrade' })
    expect(reverted).toMatchObject({ version: oldItem.version, artifact: initial.artifact,
      scope: 'workspace', workspaceRoot: await realpath(workspace), reviewSha256: oldReview,
      permissions: initial.permissions, updatePolicy: initial.updatePolicy })
    expect(await installedSkillIds(reverted.artifact.location)).toEqual(previousSkillIds)
    expect(await readFile(join(workspace, 'existing.md'), 'utf8')).toBe('Existing user file')
  }, 30_000)

  it('retries transient network errors and reuses the local SHA-256 part cache', async () => {
    const main = await archive('SKILL.md', '# Cached Skill')
    const record = {
      packageId: packageItem.id,
      reviewSha256: marketplacePackageReviewSha256(packageItem),
      platform: process.platform,
      arch: process.arch,
      parts: [main.part]
    }
    const cacheDir = await target()
    let calls = 0
    const flakyDownload = vi.fn<typeof fetch>(async () => {
      calls += 1
      if (calls === 1) throw new Error('SSL_ERROR_SYSCALL')
      return new Response(new Uint8Array(main.bytes))
    })

    const firstDir = await target()
    await materializeMarketplaceMirror(packageItem, record, firstDir, flakyDownload, {
      cacheDirectory: cacheDir,
      retryDelayMs: () => 0
    })
    expect(flakyDownload).toHaveBeenCalledTimes(2)
    expect(await readFile(join(firstDir, 'SKILL.md'), 'utf8')).toBe('# Cached Skill')

    const offlineDownload = vi.fn<typeof fetch>(async () => {
      throw new Error('should hit cache without network')
    })
    const secondDir = await target()
    await materializeMarketplaceMirror(packageItem, record, secondDir, offlineDownload, {
      cacheDirectory: cacheDir,
      retryDelayMs: () => 0
    })
    expect(offlineDownload).not.toHaveBeenCalled()
    expect(await readFile(join(secondDir, 'SKILL.md'), 'utf8')).toBe('# Cached Skill')
  })

  it.each([
    ['video-shotcraft', 'darwin', 'arm64'],
    ['video-shotcraft', 'win32', 'x64'],
    ['arch-diagram-skill', 'darwin', 'arm64'],
    ['blender-skills', 'darwin', 'arm64'],
    ['browser-skill', 'darwin', 'arm64'],
    ['antv-chart-skill', 'darwin', 'arm64']
  ] as const)('materializes bundled offline featured skill %s on %s %s without network', async (id, platform, arch) => {
    const item = getOfficialMarketplaceCatalog().find(entry => entry.id === id)!
    const record = mirrorRecordFor(item, undefined, platform, arch)!
    const download = vi.fn<typeof fetch>(async () => { throw new Error('offline') })
    const directory = await target()
    await materializeMarketplaceMirror(item, record, directory, download)
    expect(download).not.toHaveBeenCalled()
    const roots = await marketplacePackageSkillRoots(directory)
    const skills = (await SkillRuntime.create({ enabled: true, roots, legacySkillMd: true })).diagnostics()
    expect(skills.skills.length).toBeGreaterThanOrEqual(1)
    expect(marketplaceSkillReadiness(skills, directory, declaredMarketplaceSkills(item.components, item)!)).toBe('loaded')
  })

  it('uses no upstream fallback when the shipped lock lacks the package', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('unexpected upstream') }))
    const unknownRevision = { ...videoShotcraftItem, version: 'missing-from-lock' }
    await expect(materializeCatalogPackage(unknownRevision, await target())).rejects.toThrow('睿威官方镜像')
    expect(fetch).not.toHaveBeenCalled()
  })
})
