import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NGINX_VHOST_ROOTS_PYTHON, verifyProductPublication } from './workwise-product-public-verification.mjs'

const manifest = JSON.parse(readFileSync(new URL('../website/data/workwise-product.json', import.meta.url)))
const productPageSource = readFileSync(new URL('../website/products/workwise/index.php', import.meta.url), 'utf8')
const html = `"softwareVersion":"v${manifest.version}" ${manifest.name} v${manifest.version} 已发布 releases/tag/v${manifest.version} ${manifest.platforms.map((item) => item.url).join(' ')}`
const options = { attempts: 2, delay: async () => {}, log: () => {} }
const goodResponse = (url) => {
  if (String(url).includes('/data/')) return Response.json(manifest)
  if (String(url).includes('/releases/')) return new Response('data', { status: 206, headers: { 'content-range': 'bytes 0-3/100' } })
  return new Response(html)
}

test('manifest-only validation accepts a data-only source and rejects changed download identities', () => {
  const directory = mkdtempSync(join(tmpdir(), 'workwise-data-only-source-'))
  try {
    mkdirSync(join(directory, 'data'))
    const dataPath = join(directory, 'data/workwise-product.json')
    const validate = () => execFileSync(process.execPath, [new URL('./deploy-workwise-product-page.mjs', import.meta.url).pathname,
      'validate', '--source', directory, '--version', manifest.version, '--mode', 'manifest-only'], { stdio: 'pipe' })
    writeFileSync(dataPath, JSON.stringify(manifest))
    validate()
    const changed = structuredClone(manifest)
    changed.platforms[0].url = `https://other.example${changed.platforms[0].url}`
    writeFileSync(dataPath, JSON.stringify(changed))
    assert.throws(validate, /Invalid published installer identity/)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('manifest deployment journals and rolls back only the exact product data', () => {
  const source = readFileSync(new URL('./deploy-workwise-product-page.mjs', import.meta.url), 'utf8')
  const transaction = source.match(/const MANIFEST_TRANSACTION = String.raw`([\s\S]*?)\n`/)?.[1]
  assert.ok(transaction)
  const directory = mkdtempSync(join(tmpdir(), 'workwise-manifest-transaction-'))
  const live = join(directory, 'site/data/workwise-product.json')
  const next = join(directory, 'stage/data/workwise-product.json')
  const page = join(directory, 'site/index.php')
  const previous = '{"version":"0.5.7"}\n'
  const desired = '{"version":"0.5.8","releaseChannel":"stable"}\n'
  const sha = (text) => createHash('sha256').update(text).digest('hex')
  const run = (operation, previousDigest = sha(previous)) => execFileSync('bash', ['-s', '--', operation, previousDigest, sha(desired)], {
    encoding: 'utf8', stdio: 'pipe', env: { ...process.env, FIXTURE_ROOT: directory }, input: `
set -euo pipefail
operation="$1"
previous_digest="$2"
next_digest="$3"
deploy_id=fixture
version=0.5.8
site_root=/www/releases/fixture/site
stage="$FIXTURE_ROOT/stage"
json_path="$site_root/data/workwise-product.json"
include_path="$site_root/includes/workwise_product.php"
php_container=fixture
map_path() { printf '%s' "$FIXTURE_ROOT/\${1#/www/releases/fixture/}"; }
fail() { printf '%s\\n' "$1" >&2; exit 1; }
container_run() {
  local arg
  local args=()
  for arg in "$@"; do
    case "$arg" in /www/releases/fixture/*) args+=("$(map_path "$arg")") ;; *) args+=("$arg") ;; esac
  done
  "\${args[@]}"
}
container_write() { cat > "$(map_path "$1")"; }
docker() {
  case "$*" in
    *stream_get_contents*) cat >/dev/null ;;
    *) container_run cat "$json_path" | python3 -c 'import json,sys; print(json.load(sys.stdin)["version"],end="")' ;;
  esac
}
${transaction}
` })
  try {
    mkdirSync(join(directory, 'site/data'), { recursive: true })
    mkdirSync(join(directory, 'stage/data'), { recursive: true })
    writeFileSync(live, previous)
    writeFileSync(next, desired)
    writeFileSync(page, 'site-owned PHP without old template marker')
    assert.throws(() => run('deploy-manifest', '0'.repeat(64)), /changed before deployment/)
    assert.equal(readFileSync(live, 'utf8'), previous)
    run('deploy-manifest')
    assert.equal(readFileSync(live, 'utf8'), desired)
    run('rollback-manifest')
    assert.equal(readFileSync(live, 'utf8'), previous)
    assert.equal(readFileSync(page, 'utf8'), 'site-owned PHP without old template marker')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('product JSON-LD falls back to the canonical public download namespace', () => {
  assert.match(productPageSource, /'downloadUrl'\s*=>[^\n]*\?\?\s*'\/downloads\/railwise-ai\/'/)
})

test('failure rollback reads the screenshot inventory inside the web container', () => {
  const source = readFileSync(new URL('./deploy-workwise-product-page.mjs', import.meta.url), 'utf8')
  const restore = source.match(/restore_screenshots\(\) \{[\s\S]*?\n\}/)?.[0]
  assert.ok(restore)
  for (const hadScreenshots of [true, false]) {
    const directory = mkdtempSync(join(tmpdir(), 'workwise-rollback-'))
    try {
      const backup = join(directory, 'backup')
      const images = join(directory, 'site/products/screenshots/workwise')
      mkdirSync(backup, { recursive: true })
      mkdirSync(images, { recursive: true })
      writeFileSync(join(backup, 'deployed-screenshots.txt'), 'existing.jpg\nintroduced.jpg\n')
      writeFileSync(join(images, 'existing.jpg'), 'new existing image')
      writeFileSync(join(images, 'introduced.jpg'), 'introduced image')
      writeFileSync(join(images, 'unrelated.jpg'), 'preserve this image')
      if (hadScreenshots) {
        mkdirSync(join(backup, 'screenshots'))
        writeFileSync(join(backup, 'screenshots/existing.jpg'), 'original image')
      }
      // /container-only has no host-side files; every container operation is
      // redirected into a fixture filesystem, reproducing the mount boundary.
      execFileSync('bash', ['-s'], { encoding: 'utf8', env: { ...process.env, FIXTURE_ROOT: directory }, input: `
set -euo pipefail
backup=/container-only/backup
site_root=/container-only/site
container_run() {
  local arg
  local args=()
  for arg in "$@"; do
    case "$arg" in
      /container-only/*) args+=("$FIXTURE_ROOT/\${arg#/container-only/}") ;;
      *) args+=("$arg") ;;
    esac
  done
  "\${args[@]}"
}
${restore}
restore_screenshots
` })
      assert.equal(existsSync(join(images, 'introduced.jpg')), false)
      assert.equal(readFileSync(join(images, 'unrelated.jpg'), 'utf8'), 'preserve this image')
      if (hadScreenshots) assert.equal(readFileSync(join(images, 'existing.jpg'), 'utf8'), 'original image')
      else assert.equal(existsSync(join(images, 'existing.jpg')), false)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  }
})

test('discovers only direct roots from the exact active www.railwise.cn server', () => {
  const directory = mkdtempSync(join(tmpdir(), 'workwise-nginx-roots-'))
  const dumpPath = join(directory, 'nginx-dump.txt')
  try {
    writeFileSync(dumpPath, String.raw`# configuration file /etc/nginx/nginx.conf:
http {
  server {
    server_name railwise.cn www.railwise.cn;
    root "/www/audit-releases/audit-20260924-final/site";
    location /legacy/ { root /www/audit-releases/audit-old/site; }
  }
  server {
    server_name www.other.example;
    root /www/audit-releases/audit-other/site;
  }
  server {
    server_name www.railwise.cn;
    location / { root /www/audit-releases/audit-nested/site; }
  }
  server {
    server_name www.railwise.cn;
    root /www/audit-releases/../escaped/site;
  }
}
`)
    const roots = execFileSync('python3', ['-c', NGINX_VHOST_ROOTS_PYTHON, dumpPath], { encoding: 'utf8' })
    assert.deepEqual(roots.trim().split('\n'), ['/www/audit-releases/audit-20260924-final/site'])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('normalizes a trailing slash and accepts release identifiers with dots', () => {
  const directory = mkdtempSync(join(tmpdir(), 'workwise-nginx-roots-'))
  const dumpPath = join(directory, 'nginx-dump.txt')
  try {
    writeFileSync(dumpPath, String.raw`http {
  server {
    server_name www.railwise.cn;
    root "/www/audit-releases/audit-20260924-final.1/site/";
  }
}
`)
    const roots = execFileSync('python3', ['-c', NGINX_VHOST_ROOTS_PYTHON, dumpPath], { encoding: 'utf8' })
    assert.deepEqual(roots.trim().split('\n'), ['/www/audit-releases/audit-20260924-final.1/site'])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('discovers the actual canonical website release root and rejects traversal or foreign hosts', () => {
  const directory = mkdtempSync(join(tmpdir(), 'workwise-nginx-roots-'))
  const dumpPath = join(directory, 'nginx-dump.txt')
  try {
    writeFileSync(dumpPath, String.raw`http {
  server { server_name www.railwise.cn; root /www/releases/20261003-084327-76c48d0/site/; }
  server { server_name www.railwise.cn; root /www/releases/../site; }
  server { server_name www.other.example; root /www/releases/other/site; }
  server { server_name www.railwise.cn; root /www/releases/../../escaped/site; }
}`)
    const roots = execFileSync('python3', ['-c', NGINX_VHOST_ROOTS_PYTHON, dumpPath], { encoding: 'utf8' })
    assert.deepEqual(roots.trim().split('\n'), ['/www/releases/20261003-084327-76c48d0/site'])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('keeps conflicting active host roots visible so deployment fails closed', () => {
  const directory = mkdtempSync(join(tmpdir(), 'workwise-nginx-roots-'))
  const dumpPath = join(directory, 'nginx-dump.txt')
  try {
    writeFileSync(dumpPath, String.raw`http {
  server { server_name www.railwise.cn; root /www/audit-releases/audit-one/site; }
  server { server_name www.railwise.cn; root /www/audit-releases/audit-two/site; }
}
`)
    const roots = execFileSync('python3', ['-c', NGINX_VHOST_ROOTS_PYTHON, dumpPath], { encoding: 'utf8' })
    assert.deepEqual(roots.trim().split('\n'), [
      '/www/audit-releases/audit-one/site',
      '/www/audit-releases/audit-two/site'
    ])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('retries a stale normal page and verifies both URLs, manifest and all installers', async () => {
  const calls = []
  await verifyProductPublication(manifest, { ...options, fetcher: async (url) => {
    calls.push(String(url))
    return calls.length === 1 ? new Response('"softwareVersion":"v0.5.0"') : goodResponse(url)
  } })
  assert.equal(calls.filter((url) => url.endsWith('/products/workwise/')).length, 2)
  assert.equal(calls.filter((url) => url.endsWith('/products/railwise-ai/')).length, 1)
  assert.equal(calls.filter((url) => url.includes('?release=')).length, 1)
  assert.equal(calls.filter((url) => url.includes('/releases/')).length, 3)
})

test('persistent stale default URL fails even when cache-busting URL would be fresh', async () => {
  let attempts = 0
  await assert.rejects(verifyProductPublication(manifest, { ...options, fetcher: async (url) => {
    attempts++
    return String(url).endsWith('/products/workwise/') ? new Response('"softwareVersion":"v0.5.0"') : goodResponse(url)
  } }), /Observed page version v0.5.0/)
  assert.equal(attempts, 2)
})

test('a fresh legacy URL cannot mask stale canonical product content', async () => {
  const calls = []
  await assert.rejects(verifyProductPublication(manifest, { ...options, fetcher: async (url) => {
    calls.push(String(url))
    return String(url).endsWith('/products/railwise-ai/') ? new Response('"softwareVersion":"v0.5.1"') : goodResponse(url)
  } }), /Observed page version v0.5.1/)
  assert.equal(calls.filter((url) => url.endsWith('/products/workwise/')).length, 2)
  assert.equal(calls.filter((url) => url.endsWith('/products/railwise-ai/')).length, 2)
})

test('correct page cannot mask an old public manifest or stale installer metadata', async () => {
  const withStaleInstaller = (metadata) => ({
    ...manifest,
    platforms: manifest.platforms.map((platform, index) => index === 0 ? { ...platform, ...metadata } : platform)
  })
  for (const bad of [
    { ...manifest, version: '0.5.0' },
    withStaleInstaller({ sha256: '0'.repeat(64) }),
    withStaleInstaller({ sizeBytes: 1 }),
    withStaleInstaller({ downloadUrl: manifest.platforms[0].downloadUrl.replaceAll(manifest.version, '0.5.0') }),
    withStaleInstaller({ mirrorSha256: '0'.repeat(64) })
  ]) {
    await assert.rejects(verifyProductPublication(manifest, { ...options, fetcher: async (url) =>
      String(url).includes('/data/') ? Response.json(bad) : goodResponse(url)
    }), /Public manifest version|Public installer metadata mismatch/)
  }
})

test('missing download content and unsupported Range responses remain failures', async () => {
  await assert.rejects(verifyProductPublication(manifest, { ...options, fetcher: async (url) =>
    String(url).includes('/products/') ? new Response(html.replace(manifest.platforms[0].url, '')) : goodResponse(url)
  }), /missing expected content/)
  await assert.rejects(verifyProductPublication(manifest, { ...options, fetcher: async (url) =>
    String(url).includes('/releases/') ? new Response('full file', { status: 200 }) : goodResponse(url)
  }), /Installer Range verification failed/)
})

test('published-page rollback restores distinct legacy and canonical bytes from a release-root backup', () => {
  const source = readFileSync(new URL('./deploy-workwise-product-page.mjs', import.meta.url), 'utf8')
  const script = source.match(/const ROLLBACK_SCRIPT = String.raw`([\s\S]*?)\n`/)?.[1]
  assert.ok(script)
  const operations = script.slice(script.indexOf('release_root="$1"')).replace('discover_web_container\n', '')
  const directory = mkdtempSync(join(tmpdir(), 'workwise-canonical-rollback-'))
  const virtualRoot = '/www/releases/20261003-084327-76c48d0'
  const site = join(directory, 'site')
  const backup = join(directory, '.workwise-product-backups/run-1')
  try {
    mkdirSync(join(site, 'products/workwise'), { recursive: true })
    mkdirSync(join(site, 'products/railwise-ai'), { recursive: true })
    mkdirSync(join(site, 'includes'), { recursive: true })
    mkdirSync(join(site, 'data'), { recursive: true })
    mkdirSync(backup, { recursive: true })
    const fixtures = [
      ['product-page.php', 'products/workwise/index.php', 'original legacy'],
      ['canonical-product-page.php', 'products/railwise-ai/index.php', 'original canonical'],
      ['workwise_product.php', 'includes/workwise_product.php', 'original include'],
      ['workwise-product.json', 'data/workwise-product.json', '{"version":"0.5.1"}']
    ]
    for (const [name, relative, bytes] of fixtures) {
      writeFileSync(join(backup, name), bytes)
      writeFileSync(join(site, relative), 'new publication bytes')
    }
    writeFileSync(join(backup, 'deployed-screenshots.txt'), '')
    execFileSync('bash', ['-s', '--', '/opt/1panel/1panel/www/sites/www.railwise.cn/index/downloads/workwise', 'run-1'], {
      encoding: 'utf8', env: { ...process.env, FIXTURE_ROOT: directory }, input: `
set -euo pipefail
site_root='${virtualRoot}/site'
container_run() {
  local arg
  local args=()
  for arg in "$@"; do
    case "$arg" in
      ${virtualRoot}/*) args+=("$FIXTURE_ROOT/\${arg#${virtualRoot}/}") ;;
      *) args+=("$arg") ;;
    esac
  done
  "\${args[@]}"
}
${operations}
`
    })
    for (const [, relative, bytes] of fixtures) assert.equal(readFileSync(join(site, relative), 'utf8'), bytes)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('generic source validation remains compatible with historical content-only sources lacking a canonical entry', () => {
  const directory = mkdtempSync(join(tmpdir(), 'workwise-source-compatible-'))
  try {
    mkdirSync(join(directory, 'products/workwise'), { recursive: true })
    mkdirSync(join(directory, 'includes'), { recursive: true })
    mkdirSync(join(directory, 'data'), { recursive: true })
    writeFileSync(join(directory, 'products/workwise/index.php'), '<?php echo "historical content source";')
    writeFileSync(join(directory, 'includes/workwise_product.php'), '<?php echo "historical include";')
    writeFileSync(join(directory, 'data/workwise-product.json'), JSON.stringify(manifest))
    const output = execFileSync(process.execPath, [new URL('./deploy-workwise-product-page.mjs', import.meta.url).pathname, 'validate', '--source', directory, '--version', manifest.version], { encoding: 'utf8' })
    assert.match(output, /Validated WorkWise website source/)
    assert.throws(() => execFileSync(process.execPath, [new URL('./deploy-workwise-product-page.mjs', import.meta.url).pathname, 'deploy', '--source', directory, '--version', manifest.version, '--deploy-id', 'compatibility-fixture'], { encoding: 'utf8', stdio: 'pipe' }), /Missing website source file: products\/railwise-ai\/index.php/)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('historical full-page backups restore their original targets while preserving untouched canonical content', () => {
  const source = readFileSync(new URL('./deploy-workwise-product-page.mjs', import.meta.url), 'utf8')
  const script = source.match(/const ROLLBACK_SCRIPT = String.raw`([\s\S]*?)\n`/)?.[1]
  const operations = script.slice(script.indexOf('release_root="$1"')).replace('discover_web_container\n', '')
  const directory = mkdtempSync(join(tmpdir(), 'workwise-legacy-backup-'))
  const virtualRoot = '/www/audit-releases/audit-historical'
  const site = join(directory, 'site')
  const backup = join(directory, '.workwise-product-backups/run-old')
  try {
    for (const path of ['products/workwise', 'products/railwise-ai', 'includes', 'data']) mkdirSync(join(site, path), { recursive: true })
    mkdirSync(backup, { recursive: true })
    const fixtures = [
      ['product-page.php', 'products/workwise/index.php', 'original legacy'],
      ['workwise_product.php', 'includes/workwise_product.php', 'original include'],
      ['workwise-product.json', 'data/workwise-product.json', '{"version":"0.5.1"}']
    ]
    for (const [name, relative, bytes] of fixtures) {
      writeFileSync(join(backup, name), bytes)
      writeFileSync(join(site, relative), 'new publication bytes')
    }
    writeFileSync(join(site, 'products/railwise-ai/index.php'), 'canonical was untouched')
    writeFileSync(join(backup, 'deployed-screenshots.txt'), '')
    execFileSync('bash', ['-s', '--', '/opt/1panel/1panel/www/sites/www.railwise.cn/index/downloads/workwise', 'run-old'], {
      encoding: 'utf8', env: { ...process.env, FIXTURE_ROOT: directory }, input: `
set -euo pipefail
site_root='${virtualRoot}/site'
container_run() {
  local arg
  local args=()
  for arg in "$@"; do
    case "$arg" in
      ${virtualRoot}/*) args+=("$FIXTURE_ROOT/\${arg#${virtualRoot}/}") ;;
      *) args+=("$arg") ;;
    esac
  done
  "\${args[@]}"
}
${operations}
`
    })
    for (const [, relative, bytes] of fixtures) assert.equal(readFileSync(join(site, relative), 'utf8'), bytes)
    assert.equal(readFileSync(join(site, 'products/railwise-ai/index.php'), 'utf8'), 'canonical was untouched')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('discovers the actual canonical website release root even when locations contain URL #fragments', () => {
  const directory = mkdtempSync(join(tmpdir(), 'workwise-nginx-roots-'))
  const dumpPath = join(directory, 'nginx-dump.txt')
  try {
    writeFileSync(dumpPath, String.raw`http {
  server {
    server_name www.railwise.cn;
    root /www/releases/20261220-104240-85e89dd/site;
    # real nginx comment { ignored }
    location = /products/cli { return 301 /products/railwise-ai/$is_args$args#cli; }
    location = /products/cli/ { return 301 /products/railwise-ai/$is_args$args#cli; }
  }
}`)
    const roots = execFileSync('python3', ['-c', NGINX_VHOST_ROOTS_PYTHON, dumpPath], { encoding: 'utf8' })
    assert.deepEqual(roots.trim().split('\n'), ['/www/releases/20261220-104240-85e89dd/site'])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('accepts the refactored 正式版 product page banner as well as legacy 已发布 wording', async () => {
  const formalHtml = `"softwareVersion":"v${manifest.version}" ${manifest.name} v${manifest.version} 正式版 releases/tag/v${manifest.version} ${manifest.platforms.map((item) => item.url).join(' ')}`
  await verifyProductPublication(manifest, {
    ...options,
    fetcher: async (url) => (String(url).includes('/products/') ? new Response(formalHtml) : goodResponse(url))
  })
  const missingBannerHtml = `"softwareVersion":"v${manifest.version}" releases/tag/v${manifest.version} ${manifest.platforms.map((item) => item.url).join(' ')}`
  await assert.rejects(
    verifyProductPublication(manifest, {
      ...options,
      fetcher: async (url) => (String(url).includes('/products/') ? new Response(missingBannerHtml) : goodResponse(url))
    }),
    /missing expected content/
  )
})

test('live canonical guard accepts its own deployed shim on a second run and rejects unknown PHP', () => {
  const source = readFileSync(new URL('./deploy-workwise-product-page.mjs', import.meta.url), 'utf8')
  const guard = source.match(/verify_live_targets\(\) \{[\s\S]*?\n\}/)?.[0]
  assert.ok(guard)
  const directory = mkdtempSync(join(tmpdir(), 'workwise-repeat-deploy-'))
  try {
    writeFileSync(join(directory, 'legacy.php'), '$workwiseManifest = rw_workwise_manifest();')
    writeFileSync(join(directory, 'include.php'), 'function rw_workwise_manifest()')
    writeFileSync(join(directory, 'manifest.json'), '{"releaseChannel": "stable"}')
    const shim = readFileSync(new URL('../website/products/railwise-ai/index.php', import.meta.url), 'utf8')
    const invoke = () => execFileSync('bash', ['-s'], { encoding: 'utf8', env: { ...process.env, FIXTURE_ROOT: directory }, input: `
set -euo pipefail
page_path="$FIXTURE_ROOT/legacy.php"
canonical_page_path="$FIXTURE_ROOT/canonical.php"
include_path="$FIXTURE_ROOT/include.php"
json_path="$FIXTURE_ROOT/manifest.json"
container_run() { "$@"; }
fail() { echo "$1" >&2; exit 65; }
${guard}
verify_live_targets
` })
    writeFileSync(join(directory, 'canonical.php'), '$workwiseManifest = rw_workwise_manifest();')
    assert.doesNotThrow(invoke)
    writeFileSync(join(directory, 'canonical.php'), shim)
    assert.doesNotThrow(invoke)
    writeFileSync(join(directory, 'canonical.php'), '<?php require "/unapproved/page.php";')
    assert.throws(invoke, /live canonical product page marker was not recognized/)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
