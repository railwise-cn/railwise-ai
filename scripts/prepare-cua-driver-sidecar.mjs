import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import JSZip from 'jszip'

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const MANIFEST_PATH = join(REPO_ROOT, 'src', 'shared', 'managed-dependencies.json')
const DEFAULT_MIRROR_BASE = (process.env.WORKWISE_MANAGED_DEPENDENCIES_MIRROR_BASE_URL || 'https://www.railwise.cn/downloads/workwise/dependencies').replace(/\/+$/, '')

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

function parseArgs(argv) {
  let platform = process.platform
  let arch = process.env.WORKWISE_SIDECAR_ARCH || process.arch
  let verifyOnly = false
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--verify-only') verifyOnly = true
    else if (a === '--platform' && argv[i + 1]) { platform = argv[++i] }
    else if (a === '--arch' && argv[i + 1]) { arch = argv[++i] }
  }
  return { platform, arch, verifyOnly }
}

function loadDependencySpec(id) {
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'))
  const entry = manifest.files.find((item) => item.id === id)
  if (!entry) throw new Error(`Missing dependency entry "${id}" in managed-dependencies.json`)
  return { entry, version: manifest.upstreamRevisions?.cuaDriver || 'cua-driver-rs-v0.83.0' }
}

async function fetchVerifiedBytes(entry, localOverridePath) {
  if (localOverridePath && existsSync(localOverridePath)) {
    const bytes = readFileSync(localOverridePath)
    if (sha256(bytes) === entry.sha256 && bytes.length === entry.size) {
      return bytes
    }
  }
  const urls = [
    ...(entry.mirrorPath ? [`${DEFAULT_MIRROR_BASE}/${entry.mirrorPath.replace(/^\/+/, '')}`] : []),
    entry.sourceUrl
  ].filter(Boolean)

  let lastError
  for (const url of urls) {
    try {
      const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(120_000) })
      if (!response.ok) throw new Error(`HTTP ${response.status} from ${url}`)
      const bytes = Buffer.from(await response.arrayBuffer())
      const actualHash = sha256(bytes)
      if (actualHash !== entry.sha256 || bytes.length !== entry.size) {
        throw new Error(`Integrity mismatch from ${url}: expected sha256=${entry.sha256} size=${entry.size}, got sha256=${actualHash} size=${bytes.length}`)
      }
      return bytes
    } catch (error) {
      lastError = error
      console.warn(`[cua-sidecar] Download attempt failed for ${entry.id} (${url}): ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  throw lastError ?? new Error(`Unable to fetch ${entry.id}`)
}

function verifySidecarDir(outDir, executableName) {
  const binPath = join(outDir, executableName)
  const licensePath = join(outDir, 'LICENSE.md')
  const manifestPath = join(outDir, 'sidecar-manifest.json')
  if (!existsSync(binPath) || !existsSync(licensePath) || !existsSync(manifestPath)) {
    throw new Error(`[cua-sidecar] Missing required sidecar files in ${outDir}`)
  }
  const meta = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const actualHash = sha256(readFileSync(binPath))
  if (meta.executableSha256 !== actualHash) {
    throw new Error(`[cua-sidecar] Executable hash mismatch in ${outDir}: expected ${meta.executableSha256}, got ${actualHash}`)
  }
  const size = statSync(binPath).size
  if (size < 1024 * 1024) {
    throw new Error(`[cua-sidecar] Executable looks unexpectedly small (${size} bytes): ${binPath}`)
  }
  return { binPath, size, version: meta.version, executableSha256: actualHash }
}

async function main() {
  const { platform, arch, verifyOnly } = parseArgs(process.argv.slice(2))
  if (!((platform === 'darwin' && (arch === 'arm64' || arch === 'x64')) || (platform === 'win32' && arch === 'x64'))) {
    throw new Error(`[cua-sidecar] Unsupported target ${platform}-${arch}`)
  }
  const assetId = platform === 'darwin' ? 'cua-driver-darwin-universal' : 'cua-driver-win32-x64'
  const executableName = platform === 'win32' ? 'cua-driver.exe' : 'cua-driver'
  const outDir = join(REPO_ROOT, 'build', 'sidecars', `cua-driver-${platform}-${arch}`)
  const { entry: binEntry } = loadDependencySpec(assetId)
  const { entry: licenseEntry } = loadDependencySpec('cua-driver-license')

  if (verifyOnly) {
    const verified = verifySidecarDir(outDir, executableName)
    console.log(`[cua-sidecar] Verified ${platform}-${arch} (${verified.version}, ${(verified.size / (1024 * 1024)).toFixed(1)} MB): ${verified.binPath}`)
    return
  }

  // Fast skip if already staged with matching upstream archive sha256.
  const manifestPath = join(outDir, 'sidecar-manifest.json')
  if (existsSync(manifestPath)) {
    try {
      const existing = JSON.parse(readFileSync(manifestPath, 'utf8'))
      if (existing.archiveSha256 === binEntry.sha256 && existing.licenseSha256 === licenseEntry.sha256) {
        const verified = verifySidecarDir(outDir, executableName)
        console.log(`[cua-sidecar] Reusing verified ${platform}-${arch} sidecar (${(verified.size / (1024 * 1024)).toFixed(1)} MB).`)
        return
      }
    } catch { /* rebuild cleanly */ }
  }

  const [archiveBytes, licenseBytes] = await Promise.all([
    fetchVerifiedBytes(binEntry, process.env.WORKWISE_CUA_ARCHIVE_PATH),
    fetchVerifiedBytes(licenseEntry, process.env.WORKWISE_CUA_LICENSE_PATH)
  ])

  const tempDir = mkdtempSync(join(tmpdir(), 'railwise-cua-sidecar-'))
  try {
    const extractedBin = join(tempDir, executableName)
    if (binEntry.name.endsWith('.zip')) {
      const zip = await JSZip.loadAsync(archiveBytes, { checkCRC32: true })
      const matches = Object.values(zip.files).filter((f) => !f.dir && basename(f.name) === executableName)
      if (matches.length !== 1) throw new Error(`[cua-sidecar] Expected 1 ${executableName} inside ${binEntry.name}, found ${matches.length}`)
      writeFileSync(extractedBin, await matches[0].async('nodebuffer'))
    } else {
      const archiveFile = join(tempDir, binEntry.name)
      writeFileSync(archiveFile, archiveBytes)
      const listing = execFileSync('tar', ['-tzf', archiveFile], { encoding: 'utf8' }).trim().split('\n').filter(Boolean)
      const matches = listing.filter((name) => basename(name) === executableName)
      if (matches.length !== 1) throw new Error(`[cua-sidecar] Expected 1 ${executableName} inside ${binEntry.name}, found ${matches.length}`)
      const content = execFileSync('tar', ['-xOzf', archiveFile, matches[0]], { maxBuffer: 180 * 1024 * 1024 })
      writeFileSync(extractedBin, content)
    }

    mkdirSync(outDir, { recursive: true })
    const finalBin = join(outDir, executableName)

    if (platform === 'darwin') {
      const lipoArch = arch === 'arm64' ? 'arm64' : 'x86_64'
      try {
        execFileSync('lipo', ['-thin', lipoArch, extractedBin, '-output', finalBin], { stdio: 'pipe' })
      } catch {
        // Fallback if already single-arch or lipo unavailable.
        copyFileSync(extractedBin, finalBin)
      }
      chmodSync(finalBin, 0o755)
    } else {
      copyFileSync(extractedBin, finalBin)
    }

    writeFileSync(join(outDir, 'LICENSE.md'), licenseBytes)
    const finalHash = sha256(readFileSync(finalBin))
    writeFileSync(manifestPath, `${JSON.stringify({
      schema: 'railwise.cua-driver-sidecar',
      version: binEntry.version || '0.83.0',
      license: 'MIT',
      platform,
      arch,
      archiveSha256: binEntry.sha256,
      licenseSha256: licenseEntry.sha256,
      executableSha256: finalHash
    }, null, 2)}\n`)

    const verified = verifySidecarDir(outDir, executableName)
    console.log(`[cua-sidecar] Prepared ${platform}-${arch} MIT sidecar (${(verified.size / (1024 * 1024)).toFixed(1)} MB): ${verified.binPath}`)
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
}

await main()
