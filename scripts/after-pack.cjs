const { execFileSync } = require('node:child_process')
const {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync
} = require('node:fs')
const { join } = require('node:path')
const { verifyAsarArchive } = require('./verify-packaged-asar.cjs')
const {
  adHocSignMacSidecar,
  verifyMarkItDownSidecar
} = require('./verify-packaged-markitdown.cjs')
const { verifyCandidateSourceTree } = require('./candidate-source-provenance.cjs')
const { verifyMacRuntimeEntitlements } = require('./mac-notarize.cjs')._internals
const { verifyBundledDependencyArtifacts } = require('./dependency-artifact-policy.cjs')
const { verifyPackagedMarkdownRendering } = require('./verify-packaged-markdown-rendering.cjs')
const { verifyPackagedCanvas } = require('./runtime-package-packaging.cjs')
const { excludeMacPngResources } = require('./mac-resource-signing.cjs')

const MAC_ENTITLEMENTS_PATH = join(__dirname, '..', 'build', 'entitlements.mac.plist')

const MANAGED_RUNTIME_REQUIRED_PATHS = [
  'kun/dist/cli/serve-entry.js',
  'kun/package.json',
  'kun/package-lock.json',
  'kun/node_modules/zod/package.json',
  'kun/node_modules/diff/package.json',
  'kun/node_modules/parse5/package.json',
  'kun/node_modules/pptxgenjs/package.json',
  'kun/node_modules/@modelcontextprotocol/sdk/package.json',
  'src/asset/skills/ppt-master/scripts/svg_to_pptx.py'
]

function normalizePlatform(platform) {
  return platform === 'win' ? 'win32' : platform
}

function appBundlePath(context) {
  return join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
}

function packedResourcesDir(context) {
  if (normalizePlatform(context.electronPlatformName) === 'darwin') {
    return join(appBundlePath(context), 'Contents', 'Resources')
  }
  return join(context.appOutDir, 'resources')
}

function normalizeArch(arch) {
  if (arch === 'x64' || arch === 'arm64') return arch
  if (arch === 0 || arch === 1) return 'x64'
  if (arch === 3) return 'arm64'
  return String(arch)
}

function converterDirNameForContext(context) {
  const platform = normalizePlatform(context.electronPlatformName)
  const arch = normalizeArch(context.arch)
  if (platform === 'darwin' && (arch === 'arm64' || arch === 'x64')) return `darwin-${arch}`
  if (platform === 'win32' && arch === 'x64') return 'win32-x64'
  return null
}

function unpackedAppRoot(context) {
  return join(packedResourcesDir(context), 'app.asar.unpacked')
}

function assertExists(path, label) {
  if (!existsSync(path)) {
    throw new Error(`[after-pack] Missing ${label}: ${path}`)
  }
}

function validateBundledKunRuntime(context) {
  const root = unpackedAppRoot(context)
  for (const relativePath of MANAGED_RUNTIME_REQUIRED_PATHS) {
    assertExists(join(root, relativePath), relativePath)
  }
  assertExists(
    join(root, 'node_modules', 'better-sqlite3', 'package.json'),
    'root better-sqlite3 dependency'
  )
}

function validateBundledUniverLicenseResources(context) {
  const sourceRoot = join(__dirname, '..', 'src', 'asset', 'builtin-integrations', 'univer')
  const targetRoot = join(packedResourcesDir(context), 'third-party', 'builtin-integrations', 'univer')
  const files = ['LICENSE-DreamNum-MIT', 'LICENSE-RxJS', 'LICENSE-Univer', 'NOTICE.txt']
  for (const name of files) {
    const source = join(sourceRoot, name)
    const target = join(targetRoot, name)
    assertExists(target, `packaged Univer license resource ${name}`)
    if (!readFileSync(target).equals(readFileSync(source))) {
      throw new Error(`[after-pack] Packaged Univer license resource differs from source: ${name}`)
    }
  }
  return { files: files.length }
}

function ensureBundledMarkItDownExecutable(context) {
  const platform = normalizePlatform(context.electronPlatformName)
  const executableName = platform === 'win32'
    ? 'workwise-markitdown.exe'
    : 'workwise-markitdown'
  const executablePath = join(
    unpackedAppRoot(context),
    'sidecars',
    'markitdown',
    executableName
  )
  assertExists(executablePath, 'MarkItDown sidecar executable')

  const before = statSync(executablePath)
  if (!before.isFile() || before.size === 0) {
    throw new Error(`[after-pack] MarkItDown sidecar is empty or not a file: ${executablePath}`)
  }

  if (platform !== 'win32') {
    chmodSync(executablePath, 0o755)
    if ((statSync(executablePath).mode & 0o111) === 0) {
      throw new Error(`[after-pack] MarkItDown sidecar is not executable: ${executablePath}`)
    }
  }
}

function ensureBundledCuaDriverExecutable(context) {
  const platform = normalizePlatform(context.electronPlatformName)
  const executableName = platform === 'win32' ? 'cua-driver.exe' : 'cua-driver'
  const sidecarRoot = join(unpackedAppRoot(context), 'sidecars', 'cua-driver')
  const executablePath = join(sidecarRoot, executableName)
  if (!existsSync(executablePath)) return
  const info = statSync(executablePath)
  if (!info.isFile() || info.size === 0) {
    throw new Error(`[after-pack] Bundled CUA Driver sidecar is empty or not a file: ${executablePath}`)
  }
  if (platform !== 'win32') {
    chmodSync(executablePath, 0o755)
    if (!hasDeveloperIdSigning()) {
      adHocSignMacSidecar(sidecarRoot)
    }
  }
  console.log(`[after-pack] Bundled MIT CUA Driver sidecar verified: ${executableName} (${(info.size / (1024 * 1024)).toFixed(1)} MB).`)
}

function validateBundledMarkItDownSidecar(context) {
  const platform = normalizePlatform(context.electronPlatformName)
  const sidecarRoot = join(unpackedAppRoot(context), 'sidecars', 'markitdown')
  if (platform === 'darwin' && !hasDeveloperIdSigning()) {
    adHocSignMacSidecar(sidecarRoot)
  }
  return verifyMarkItDownSidecar(sidecarRoot, platform)
}

function hasDeveloperIdSigning() {
  return Boolean(
    process.env.CSC_LINK ||
    process.env.CSC_NAME ||
    process.env.CSC_KEY_PASSWORD ||
    process.env.MAC_SIGN === '1'
  )
}

function activateBundledRuntimeDependencies(context) {
  const runtimeRoot = join(unpackedAppRoot(context), 'kun')
  const staged = join(runtimeRoot, 'runtime-deps')
  const target = join(runtimeRoot, 'node_modules')
  assertExists(staged, 'staged managed runtime dependencies')
  rmSync(target, { recursive: true, force: true })
  renameSync(staged, target)
}

function copyBundledMarkdownConverters(context) {
  const converterDirName = converterDirNameForContext(context)
  if (!converterDirName) return

  const sourceRoot = join(__dirname, '..', 'converters')
  const sourceDir = join(sourceRoot, converterDirName)
  if (!existsSync(sourceDir)) {
    console.log(`[after-pack] No Markdown converters for ${converterDirName}.`)
    return
  }

  const targetRoot = join(packedResourcesDir(context), 'converters')
  const targetDir = join(targetRoot, converterDirName)
  rmSync(targetDir, { recursive: true, force: true })
  mkdirSync(targetRoot, { recursive: true })
  cpSync(sourceDir, targetDir, {
    recursive: true,
    filter: (source) => !source.endsWith('.gitkeep') && !source.endsWith('.DS_Store')
  })

  const readmePath = join(sourceRoot, 'README.md')
  if (existsSync(readmePath)) cpSync(readmePath, join(targetRoot, 'README.md'))
  console.log(`[after-pack] Bundled Markdown converters: ${converterDirName}`)
}

function maybeAdhocSignMacApp(context) {
  if (normalizePlatform(context.electronPlatformName) !== 'darwin') {
    return
  }

  if (
    process.env.CSC_LINK ||
    process.env.CSC_NAME ||
    process.env.CSC_KEY_PASSWORD ||
    process.env.MAC_SIGN === '1'
  ) {
    console.log('[after-pack] Developer ID signing is enabled, skipping ad-hoc signing.')
    return
  }

  const appBundle = appBundlePath(context)
  if (!existsSync(appBundle)) {
    throw new Error(`[after-pack] App bundle not found for ad-hoc signing: ${appBundle}`)
  }

  execFileSync(
    'codesign',
    [
      '--force',
      '--deep',
      '--sign',
      '-',
      '--timestamp=none',
      '--entitlements',
      MAC_ENTITLEMENTS_PATH,
      appBundle
    ],
    { stdio: 'inherit' }
  )
  verifyMacRuntimeEntitlements(appBundle)
}

function configureMacResourceSigning(context) {
  if (normalizePlatform(context.electronPlatformName) !== 'darwin') return 0
  return excludeMacPngResources(packedResourcesDir(context), context.packager.platformSpecificBuildOptions)
}

async function afterPack(context) {
  const candidateSourceHead = process.env.WORKWISE_CANDIDATE_SOURCE_HEAD?.trim() || undefined
  if (process.env.WORKWISE_CANDIDATE === '1') {
    verifyCandidateSourceTree(join(__dirname, '..'), candidateSourceHead, { label: 'after-pack' })
  }
  activateBundledRuntimeDependencies(context)
  validateBundledKunRuntime(context)
  ensureBundledMarkItDownExecutable(context)
  validateBundledMarkItDownSidecar(context)
  ensureBundledCuaDriverExecutable(context)
  if (process.env.WORKWISE_BUNDLE_LEGACY_CONVERTERS === '1') {
    copyBundledMarkdownConverters(context)
  }
  const univerLicenses = validateBundledUniverLicenseResources(context)
  console.log(`[after-pack] Univer license resources verified: ${univerLicenses.files} files.`)
  const integrity = verifyAsarArchive(
    join(packedResourcesDir(context), 'app.asar'),
    join(__dirname, '..', 'out'),
    candidateSourceHead
  )
  console.log(
    `[after-pack] ASAR integrity passed: ${integrity.files} files, ${integrity.compiledFiles} compiled files.`
  )
  verifyBundledDependencyArtifacts(packedResourcesDir(context))
  console.log('[after-pack] Dependency developer-artifact check passed.')
  const markdownAssets = verifyPackagedMarkdownRendering(packedResourcesDir(context))
  console.log(`[after-pack] Offline Markdown rendering assets verified: ${markdownAssets.assets} assets, ${markdownAssets.notices} notices.`)
  const canvas = verifyPackagedCanvas(packedResourcesDir(context), normalizePlatform(context.electronPlatformName), normalizeArch(context.arch))
  console.log(`[after-pack] Locked canvas packages verified: ${canvas.packages} for ${canvas.platform}-${canvas.arch}.`)
  maybeAdhocSignMacApp(context)
  // electron-builder reads this same options object after afterPack returns.
  // Keep the standard signer; exclude only exact paths verified as PNG data.
  const pngResources = configureMacResourceSigning(context)
  if (pngResources) console.log(`[after-pack] Excluded ${pngResources} validated PNG resource(s) from individual code signing.`)
}

module.exports = afterPack
module.exports.MANAGED_RUNTIME_REQUIRED_PATHS = MANAGED_RUNTIME_REQUIRED_PATHS
module.exports._internals = {
  appBundlePath,
  packedResourcesDir,
  unpackedAppRoot,
  activateBundledRuntimeDependencies,
  validateBundledKunRuntime,
  ensureBundledMarkItDownExecutable,
  validateBundledMarkItDownSidecar,
  validateBundledUniverLicenseResources,
  copyBundledMarkdownConverters,
  verifyCandidateSourceTree,
  converterDirNameForContext,
  normalizeArch,
  configureMacResourceSigning
}
module.exports.MAC_ENTITLEMENTS_PATH = MAC_ENTITLEMENTS_PATH
