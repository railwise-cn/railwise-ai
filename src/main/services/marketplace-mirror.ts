import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { marketplaceHasBundledPayload, type MarketplacePackageV1 } from '../../shared/marketplace'
import { MarketplaceInstallError } from '../../shared/marketplace-install-errors'
import lock from '../../shared/marketplace-mirror-lock.json'
import { logError, logWarn } from '../logger'
import { readBoundedResponseBuffer } from './bounded-response'
import { inspectPackageDirectory, marketplacePackageReviewSha256, packageInstallLimitsFor } from './package-installation-service'
import { extractPluginArchive, inspectPluginArchive, MARKETPLACE_MIRROR_PART_BYTES } from './plugin-archive-security'
import { directFetch, systemFetch } from './system-network'

export const MARKETPLACE_MIRROR_BASE = 'https://www.railwise.cn/downloads/railwise-ai/dependencies'
const hexDigest = /^[0-9a-f]{64}$/
export const MARKETPLACE_MIRROR_RECEIPT = 'workwise.mirror.json'

export type MirrorPart = { sha256: string; size: number }
export type MirroredPackage = {
  packageId: string
  reviewSha256: string
  platform: string
  arch: string
  parts: MirrorPart[]
}

export type MaterializeMarketplaceMirrorOptions = {
  cacheDirectory?: string | null
  retryDelayMs?: (attempt: number) => number
}

export function defaultMarketplaceCacheDirectory(): string {
  return join(homedir(), '.workwise', 'marketplace', 'cache')
}

export function marketplaceMirrorPath(sha256: string): string {
  if (!hexDigest.test(sha256)) throw new Error('Invalid marketplace mirror digest.')
  return `marketplace/1/${sha256}/payload.zip`
}

export function assertMirroredPackage(record: MirroredPackage): void {
  if (!record || !hexDigest.test(record.reviewSha256) ||
      !/^[a-z0-9][-a-z0-9.]*$/.test(record.packageId) ||
      !['darwin', 'win32', 'linux'].includes(record.platform) || !['arm64', 'x64'].includes(record.arch) ||
      !Array.isArray(record.parts) || record.parts.length === 0 || record.parts.length > 128 ||
      new Set(record.parts.map(part => part.sha256)).size !== record.parts.length ||
      record.parts.some(part => !hexDigest.test(part.sha256) || !Number.isSafeInteger(part.size) || part.size < 1 || part.size > MARKETPLACE_MIRROR_PART_BYTES)) {
    throw new Error('Marketplace mirror record is invalid.')
  }
}

export function mirrorRecordFor(
  item: MarketplacePackageV1,
  records: readonly MirroredPackage[] = lock.packages,
  platform = process.platform,
  arch = process.arch
): MirroredPackage | undefined {
  const reviewSha256 = marketplacePackageReviewSha256(item)
  const candidates = records.filter(entry => entry.packageId === item.id && entry.platform === platform && entry.arch === arch)
  if (candidates.length > 1) throw new Error('Duplicate marketplace mirror records.')
  const record = candidates[0]
  if (!record || record.reviewSha256 !== reviewSha256) return undefined
  assertMirroredPackage(record)
  return record
}

function mirrorReceipt(record: MirroredPackage): string {
  return JSON.stringify({
    schemaVersion: 1,
    packageId: record.packageId,
    reviewSha256: record.reviewSha256,
    platform: record.platform,
    arch: record.arch,
    parts: record.parts.map(({ sha256, size }) => ({ sha256, size }))
  }) + '\n'
}

export async function hasMarketplaceMirrorReceipt(directory: string, record: MirroredPackage): Promise<boolean> {
  const expected = mirrorReceipt(record)
  const path = join(directory, MARKETPLACE_MIRROR_RECEIPT)
  try {
    const info = await lstat(path)
    return info.isFile() && !info.isSymbolicLink() && info.size === Buffer.byteLength(expected)
      && await readFile(path, 'utf8') === expected
  } catch {
    return false
  }
}

export function bundledMarketplaceArchivePath(sha256: string): string {
  if (!hexDigest.test(sha256)) throw new Error('Invalid marketplace mirror digest.')
  const resourceDirectory = process.resourcesPath && !process.defaultApp
    ? join(process.resourcesPath, 'marketplace-offline')
    : join(process.cwd(), 'src', 'asset', 'marketplace-offline')
  return join(resourceDirectory, `${sha256}.zip`)
}

function matchesPartDigest(buffer: Buffer, part: MirrorPart): boolean {
  return buffer.byteLength === part.size && createHash('sha256').update(buffer).digest('hex') === part.sha256
}

async function readCachedPart(cacheDirectory: string | null, part: MirrorPart): Promise<Buffer | null> {
  if (!cacheDirectory) return null
  const cachePath = join(cacheDirectory, `${part.sha256}.zip`)
  try {
    const info = await lstat(cachePath)
    if (!info.isFile() || info.isSymbolicLink() || info.size !== part.size) {
      await rm(cachePath, { force: true }).catch(() => undefined)
      return null
    }
    const bytes = await readFile(cachePath)
    if (!matchesPartDigest(bytes, part)) {
      await rm(cachePath, { force: true }).catch(() => undefined)
      return null
    }
    return bytes
  } catch {
    return null
  }
}

async function writeCachedPart(cacheDirectory: string | null, part: MirrorPart, buffer: Buffer): Promise<void> {
  if (!cacheDirectory) return
  const cachePath = join(cacheDirectory, `${part.sha256}.zip`)
  const tempPath = join(cacheDirectory, `.${part.sha256}.${randomUUID()}.tmp`)
  try {
    await mkdir(cacheDirectory, { recursive: true, mode: 0o700 })
    await writeFile(tempPath, buffer, { mode: 0o600 })
    await rename(tempPath, cachePath)
  } catch {
    await rm(tempPath, { force: true }).catch(() => undefined)
  }
}

function describeAttemptError(error: unknown): string {
  if (!error) return 'unknown error'
  if (error instanceof Error) {
    const cause = error.cause as { code?: unknown; message?: unknown } | undefined
    const code = typeof cause?.code === 'string' ? cause.code : ''
    const causeMsg = typeof cause?.message === 'string' ? cause.message : ''
    return [error.message, code, causeMsg].filter(Boolean).join(' | ')
  }
  return String(error)
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve) => setTimeout(resolve, ms))
}

type FetchAttempt = {
  label: string
  run: typeof fetch
  timeoutMs: number
}

function buildMirrorAttempts(customFetcher?: typeof fetch): FetchAttempt[] {
  if (customFetcher) {
    return [
      { label: 'custom-1', run: customFetcher, timeoutMs: 120_000 },
      { label: 'custom-2', run: customFetcher, timeoutMs: 120_000 }
    ]
  }
  // Prefer direct Node fetch first so domestic www.railwise.cn downloads bypass
  // flaky local overseas proxy nodes (which frequently drop TLS with SSL_ERROR_SYSCALL),
  // and fall back to Electron's systemFetch for corporate/proxy-only networks.
  return [
    { label: 'direct-1', run: directFetch, timeoutMs: 30_000 },
    { label: 'system-1', run: systemFetch, timeoutMs: 45_000 },
    { label: 'direct-2', run: directFetch, timeoutMs: 60_000 },
    { label: 'system-2', run: systemFetch, timeoutMs: 120_000 }
  ]
}

async function downloadMirrorPartWithRetry(
  packageId: string,
  part: MirrorPart,
  customFetcher: typeof fetch | undefined,
  retryDelayMs: (attempt: number) => number
): Promise<Buffer> {
  const url = `${MARKETPLACE_MIRROR_BASE}/${marketplaceMirrorPath(part.sha256)}`
  const attempts = buildMirrorAttempts(customFetcher)
  let lastError: unknown
  for (let index = 0; index < attempts.length; index += 1) {
    const attempt = attempts[index]!
    if (index > 0) await sleep(retryDelayMs(index))
    let response: Response
    try {
      response = await attempt.run(url, { redirect: 'error', signal: AbortSignal.timeout(attempt.timeoutMs) })
      if (!response.ok || (response.url !== '' && response.url !== url)) {
        const status = response.status
        const err = new Error(`RailWise marketplace download failed (${status}).`)
        lastError = err
        logWarn('marketplace-mirror', `Part download non-OK for ${packageId} via ${attempt.label}`, {
          sha256: part.sha256.slice(0, 12),
          status,
          url
        })
        if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
          throw new MarketplaceInstallError('download-unavailable', err.message, err)
        }
        continue
      }
    } catch (error) {
      if (error instanceof MarketplaceInstallError) throw error
      lastError = error
      logWarn('marketplace-mirror', `Part download transport failed for ${packageId} via ${attempt.label}`, {
        sha256: part.sha256.slice(0, 12),
        error: describeAttemptError(error)
      })
      continue
    }
    try {
      return await readBoundedResponseBuffer(response, part.size, 'RailWise marketplace archive')
    } catch (error) {
      if (error instanceof Error && error.message === 'RailWise marketplace archive exceeds its size limit.') {
        throw new MarketplaceInstallError('verification-failed', error.message, error)
      }
      lastError = error
      logWarn('marketplace-mirror', `Part stream interrupted for ${packageId} via ${attempt.label}`, {
        sha256: part.sha256.slice(0, 12),
        error: describeAttemptError(error)
      })
    }
  }
  logError('marketplace-mirror', `All mirror download attempts failed for ${packageId}`, {
    sha256: part.sha256,
    attempts: attempts.map((a) => a.label),
    error: describeAttemptError(lastError)
  })
  throw new MarketplaceInstallError('download-unavailable', 'RailWise marketplace download failed.', lastError)
}

async function readMarketplacePart(
  packageId: string,
  part: MirrorPart,
  bundled: boolean,
  customFetcher: typeof fetch | undefined,
  cacheDirectory: string | null,
  retryDelayMs: (attempt: number) => number
): Promise<Buffer> {
  if (bundled) {
    const path = bundledMarketplaceArchivePath(part.sha256)
    try {
      const info = await lstat(path)
      if (!info.isFile() || info.isSymbolicLink() || info.size !== part.size) {
        throw new Error('Invalid bundled archive size or path.')
      }
      return await readFile(path)
    } catch (error) {
      throw new MarketplaceInstallError('bundled-package-damaged', 'The bundled RailWise archive failed verification.', error)
    }
  }
  const cached = await readCachedPart(cacheDirectory, part)
  if (cached) return cached
  const buffer = await downloadMirrorPartWithRetry(packageId, part, customFetcher, retryDelayMs)
  if (matchesPartDigest(buffer, part)) {
    await writeCachedPart(cacheDirectory, part, buffer)
  }
  return buffer
}

export async function materializeMarketplaceMirror(
  item: MarketplacePackageV1,
  record: MirroredPackage,
  directory: string,
  fetcher?: typeof fetch,
  options: MaterializeMarketplaceMirrorOptions = {}
): Promise<void> {
  assertMirroredPackage(record)
  if (record.packageId !== item.id || record.reviewSha256 !== marketplacePackageReviewSha256(item)) {
    throw new Error('Marketplace mirror does not match the package being reviewed.')
  }
  const limits = packageInstallLimitsFor(item)
  const paths = new Set<string>()
  let expandedBytes = 0
  const bundled = marketplaceHasBundledPayload(item)
  const cacheDirectory =
    options.cacheDirectory !== undefined
      ? options.cacheDirectory
      : fetcher
        ? null
        : defaultMarketplaceCacheDirectory()
  const retryDelayMs = options.retryDelayMs ?? ((attempt) => (attempt === 1 ? 350 : 900))
  for (const part of record.parts) {
    const buffer = await readMarketplacePart(item.id, part, bundled, fetcher, cacheDirectory, retryDelayMs)
    if (!matchesPartDigest(buffer, part)) {
      throw new MarketplaceInstallError(bundled ? 'bundled-package-damaged' : 'verification-failed',
        'RailWise marketplace archive failed size or SHA-256 verification.')
    }
    const extractOptions = { verifiedMirrorPart: true } as const
    const index = inspectPluginArchive(buffer, extractOptions)
    expandedBytes += index.uncompressedBytes
    if (expandedBytes > limits.maxTotalBytes) throw new Error('Marketplace mirror exceeds its expanded size limit.')
    for (const entry of index.entries) {
      if (entry.directory) continue
      const key = entry.path.normalize('NFC').toLowerCase()
      if (paths.has(key) || key === 'workwise.catalog.json' || key === MARKETPLACE_MIRROR_RECEIPT || entry.uncompressedBytes > limits.maxFileBytes) {
        throw new Error('Marketplace mirror contains an invalid or duplicate file.')
      }
      paths.add(key)
      if (paths.size > limits.maxFiles) throw new Error('Marketplace mirror exceeds its file count limit.')
    }
    await extractPluginArchive(buffer, directory, extractOptions)
  }
  await inspectPackageDirectory(directory, limits)
  await writeFile(join(directory, MARKETPLACE_MIRROR_RECEIPT), mirrorReceipt(record), { flag: 'wx', mode: 0o600 })
}
