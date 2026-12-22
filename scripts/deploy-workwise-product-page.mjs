#!/usr/bin/env node
import publication from './release-publication.cjs'

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { runContentCommand } from './workwise-content-deploy.mjs'
import { NGINX_VHOST_ROOTS_PYTHON, verifyProductPublication } from './workwise-product-public-verification.mjs'

const SAFE_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const RELEASE_ROOT_SUFFIX = '/downloads/workwise'

function parseArgs(argv) {
  const command = argv[0]
  const flags = new Map()
  for (let index = 1; index < argv.length; index += 2) {
    const name = argv[index]
    const value = argv[index + 1]
    if (!name?.startsWith('--') || !value) throw new Error(`Invalid argument: ${name || '<empty>'}`)
    flags.set(name.slice(2), value)
  }
  return { command, flags }
}

function requireFlag(flags, name) {
  const value = String(flags.get(name) || '').trim()
  if (!value) throw new Error(`Missing --${name}`)
  return value
}

function normalizeVersion(value) {
  const version = String(value || '').trim()
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Invalid version: ${value}`)
  return version
}

function normalizeToken(value, label) {
  const token = String(value || '').trim()
  if (!SAFE_TOKEN.test(token)) throw new Error(`Invalid ${label}: ${value}`)
  return token
}

function sourceFiles(sourceDirectory, includeCanonical = false) {
  const source = resolve(sourceDirectory)
  const files = [
    { source: resolve(source, 'products/workwise/index.php'), relative: 'products/workwise/index.php' },
    { source: resolve(source, 'includes/workwise_product.php'), relative: 'includes/workwise_product.php' },
    { source: resolve(source, 'data/workwise-product.json'), relative: 'data/workwise-product.json' }
  ]
  if (includeCanonical) files.push({ source: resolve(source, 'products/railwise-ai/index.php'), relative: 'products/railwise-ai/index.php' })
  const screenshotDirectory = resolve(source, 'products/screenshots/workwise')
  if (existsSync(screenshotDirectory) && statSync(screenshotDirectory).isDirectory()) {
    for (const name of readdirSync(screenshotDirectory).sort()) {
      if (/^[A-Za-z0-9._-]+\.(?:png|jpe?g|webp)$/i.test(name)) {
        files.push({
          source: resolve(screenshotDirectory, name),
          relative: `products/screenshots/workwise/${name}`
        })
      }
    }
  }
  return files
}

function validateSource(sourceDirectory, version, includeCanonical = false) {
  const files = sourceFiles(sourceDirectory, includeCanonical)
  for (const file of files) {
    if (!existsSync(file.source) || !statSync(file.source).isFile() || statSync(file.source).size === 0) {
      throw new Error(`Missing website source file: ${file.relative}`)
    }
  }

  const manifest = validateManifest(files[2].source, version)
  return { files, manifest }
}

function validateManifest(path, version) {
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  if (manifest.version !== version) throw new Error(`Manifest version is ${manifest.version}, expected ${version}.`)
  if (manifest.releaseUrl !== `https://github.com/railwise-cn/railwise-ai/releases/tag/v${version}`) {
    throw new Error('Manifest Release URL does not match the requested version.')
  }

  const prefix = publication.detectPrefix((manifest.platforms || []).map(item => item.file), version)
  const expectedFiles = publication.publicInstallers(version, prefix).map(file => file.name)
  const platforms = Array.isArray(manifest.platforms) ? manifest.platforms : []
  if (platforms.length !== expectedFiles.length) throw new Error('Website manifest must expose exactly three installers.')
  for (const name of expectedFiles) {
    const entry = platforms.find((item) => item?.file === name)
    if (!entry || !String(entry.url || '').includes(`/stable/releases/v${version}/${name}`)) {
      throw new Error(`Missing immutable website installer entry: ${name}`)
    }
    if (!/^[a-f0-9]{64}$/.test(String(entry.sha256 || ''))) {
      throw new Error(`Invalid SHA-256 for website installer entry: ${name}`)
    }
  }
  return manifest
}

function normalizeReleaseRoot(value) {
  const root = String(value || '').trim().replace(/\/+$/, '')
  const parts = root.split('/').filter(Boolean)
  if (
    !root.startsWith('/') ||
    !root.endsWith(RELEASE_ROOT_SUFFIX) ||
    root.includes('//') ||
    parts.some((part) => part === '.' || part === '..') ||
    !/^\/[A-Za-z0-9._/-]+$/.test(root)
  ) {
    throw new Error('Unsafe website release root.')
  }
  return root
}

function readSshConfig() {
  const host = String(process.env.WORKWISE_WEBSITE_SSH_HOST || '').trim()
  const port = String(process.env.WORKWISE_WEBSITE_SSH_PORT || '').trim()
  const user = String(process.env.WORKWISE_WEBSITE_SSH_USER || '').trim()
  const keyPath = resolve(String(process.env.WORKWISE_WEBSITE_SSH_KEY_PATH || ''))
  const knownHostsPath = resolve(String(process.env.WORKWISE_WEBSITE_SSH_KNOWN_HOSTS_PATH || ''))
  const releaseRoot = normalizeReleaseRoot(process.env.WORKWISE_WEBSITE_RELEASE_ROOT)

  if (!/^(?:\d{1,3}\.){3}\d{1,3}$/.test(host) && !/^[A-Za-z0-9.-]+$/.test(host)) {
    throw new Error('Invalid website SSH host.')
  }
  const portNumber = Number.parseInt(port, 10)
  if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) {
    throw new Error('Invalid website SSH port.')
  }
  if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(user)) throw new Error('Invalid website SSH user.')
  for (const [label, path] of [['private key', keyPath], ['known_hosts', knownHostsPath]]) {
    if (!path || !existsSync(path) || !statSync(path).isFile()) throw new Error(`Missing SSH ${label}.`)
  }
  return { host, port: String(portNumber), user, keyPath, knownHostsPath, releaseRoot }
}

function sshOptions(config) {
  return [
    '-p', config.port,
    '-i', config.keyPath,
    '-o', 'BatchMode=yes',
    '-o', 'IdentitiesOnly=yes',
    '-o', 'ConnectTimeout=15',
    '-o', 'ConnectionAttempts=2',
    '-o', 'StrictHostKeyChecking=yes',
    '-o', `UserKnownHostsFile=${config.knownHostsPath}`
  ]
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`
}

function runRemote(config, script, args) {
  const remote = `bash -s -- ${args.map(shellQuote).join(' ')}`
  return execFileSync('ssh', [...sshOptions(config), `${config.user}@${config.host}`, remote], {
    input: script,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
    timeout: 5 * 60_000,
    killSignal: 'SIGKILL'
  })
}

const PREPARE_SCRIPT = String.raw`
set -euo pipefail
release_root="$1"
deploy_id="$2"
case "$release_root" in /*/downloads/workwise) ;; *) exit 64 ;; esac
stage="/tmp/workwise-product-deploy-$deploy_id/payload"
case "$stage" in /tmp/workwise-product-deploy-*/payload) ;; *) exit 64 ;; esac
install -d -m 700 "$stage/products/workwise" "$stage/products/railwise-ai" "$stage/products/screenshots/workwise" "$stage/includes" "$stage/data"
printf '%s\n' "$stage"
`

const MANIFEST_TRANSACTION = String.raw`
manifest_stage="$stage/data/workwise-product.json"
backup="$(dirname "$site_root")/.workwise-product-backups/$deploy_id"
case "$backup" in /www/audit-releases/audit-*/.workwise-product-backups/*|/www/releases/*/.workwise-product-backups/*) ;; *) exit 64 ;; esac
container_run test -f "$json_path" && ! container_run test -L "$json_path" || fail 'expected a regular live product manifest'
manifest_digest() { container_run sha256sum "$1" | cut -d ' ' -f 1; }
php_manifest_version() { docker exec "$php_container" php -r 'require $argv[1]; echo rw_workwise_manifest()["version"];' -- "$include_path"; }
current_digest="$(manifest_digest "$json_path")"
next_path="$json_path.workwise-next-$deploy_id"

restore_manifest() {
  container_run test -s "$backup/workwise-product.json" || fail 'missing product manifest backup'
  container_run cp -p "$backup/workwise-product.json" "$next_path"
  container_run mv -f "$next_path" "$json_path"
}

if [ "$operation" = 'rollback-manifest' ]; then
  [ "$current_digest" = "$next_digest" ] || fail 'live manifest changed since this deployment'
  if ! container_run test -s "$backup/workwise-product.json"; then
    printf 'This run did not replace the already active product manifest.\n'
    exit 0
  fi
  restore_manifest
  printf 'Restored the previous WorkWise product manifest.\n'
  exit 0
fi

if [ "$current_digest" = "$next_digest" ]; then
  [ "$(php_manifest_version)" = "$version" ] || fail 'PHP manifest does not match the deployed version'
  printf 'The exact product manifest is already active.\n'
  exit 0
fi
[ "$current_digest" = "$previous_digest" ] || fail 'live product manifest changed before deployment'
test -s "$manifest_stage" || fail 'missing staged product manifest'
[ "$(sha256sum "$manifest_stage" | cut -d ' ' -f 1)" = "$next_digest" ] || fail 'staged product manifest digest mismatch'
old_version="$(container_run cat "$json_path" | python3 -c 'import json,sys; print(json.load(sys.stdin)["version"])')"
[ "$(php_manifest_version)" = "$old_version" ] || fail 'PHP does not read the current product manifest'
docker exec -i "$php_container" php -r '$p=json_decode(stream_get_contents(STDIN), true); if (($p["version"] ?? "") !== $argv[1] || ($p["releaseChannel"] ?? "") !== "stable") { exit(65); }' -- "$version" < "$manifest_stage" || fail 'staged Stable manifest identity mismatch'

container_run install -d -m 700 "$backup"
! container_run test -e "$backup/workwise-product.json" || fail 'deployment identifier already has a manifest backup'
container_run cp -p "$json_path" "$backup/workwise-product.json"
container_run cp -p "$json_path" "$next_path"
container_write "$next_path" < "$manifest_stage"
[ "$(manifest_digest "$json_path")" = "$previous_digest" ] || fail 'live product manifest changed during staging'
container_run mv -f "$next_path" "$json_path"

if [ "$(manifest_digest "$json_path")" != "$next_digest" ] || [ "$(php_manifest_version)" != "$version" ]; then
  restore_manifest
  fail 'installed manifest did not match in the web and PHP runtimes'
fi
printf 'Deployed and verified the WorkWise product manifest for %s.\n' "$version"
exit 0
`

const DEPLOY_SCRIPT = String.raw`
set -euo pipefail
fail() { printf 'WorkWise product page deploy error: %s\n' "$1" >&2; exit 1; }
discover_runtime() {
  host_www_root='/opt/1panel/1panel/www'
  container_www_root='/www'
  case "$release_root" in
    "$host_www_root"/sites/www.railwise.cn/index/downloads/workwise) ;;
    *) fail 'website release root is not the approved railwise.cn document root' ;;
  esac

  web_container=''
  web_count=0
  for candidate in $(docker ps -q); do
    image="$(docker inspect --format '{{.Config.Image}}' "$candidate" 2>/dev/null || true)"
    if case "$image" in 1panel/openresty:*|*/1panel/openresty:*) true ;; *) false ;; esac \
      && docker inspect --format '{{range .Mounts}}{{println .Source .Destination .RW}}{{end}}' "$candidate" 2>/dev/null \
        | grep -Fqx "$host_www_root $container_www_root true"; then
      web_container="$candidate"
      web_count=$((web_count + 1))
    fi
  done
  [ "$web_count" -eq 1 ] || fail "expected one writable railwise.cn web mount, found $web_count"

  php_container=''
  php_count=0
  for candidate in $(docker ps -q); do
    image="$(docker inspect --format '{{.Config.Image}}' "$candidate" 2>/dev/null || true)"
    case "$image" in
      1panel-php-fpm:*|*/1panel-php-fpm:*)
        php_container="$candidate"
        php_count=$((php_count + 1))
        ;;
    esac
  done
  [ "$php_count" -eq 1 ] || fail "expected one website PHP runtime, found $php_count"

nginx_dump="$(mktemp)"
docker exec -u 0 "$web_container" nginx -T > "$nginx_dump" 2>&1 || fail 'could not inspect the active WorkWise website document root'
roots="$(python3 - "$nginx_dump" <<'PY'
${NGINX_VHOST_ROOTS_PYTHON}
PY
)"
rm -f "$nginx_dump"
[ -n "$roots" ] || fail 'could not discover the active WorkWise website document root'
  site_root=''
  root_count=0
  while IFS= read -r candidate_root; do
    [ -n "$candidate_root" ] || continue
    if docker exec -u 0 "$web_container" test -f "$candidate_root/products/workwise/index.php" \
      && docker exec -u 0 "$web_container" test -f "$candidate_root/includes/workwise_product.php" \
      && docker exec -u 0 "$web_container" test -f "$candidate_root/data/workwise-product.json" \
      && docker exec -u 0 "$web_container" test -f "$candidate_root/products/railwise-ai/index.php" \
      && docker exec "$php_container" test -f "$candidate_root/products/workwise/index.php" \
      && docker exec "$php_container" test -f "$candidate_root/products/railwise-ai/index.php"; then
      site_root="$candidate_root"
      root_count=$((root_count + 1))
    fi
  done <<EOF_ROOTS
$roots
EOF_ROOTS
  [ "$root_count" -eq 1 ] || fail "expected one active www.railwise.cn document root, found $root_count"
  printf 'Selected active www.railwise.cn document root: %s\n' "$site_root"

  page_path="$site_root/products/workwise/index.php"
  canonical_page_path="$site_root/products/railwise-ai/index.php"
  include_path="$site_root/includes/workwise_product.php"
  json_path="$site_root/data/workwise-product.json"
}
container_run() {
  docker exec -u 0 "$web_container" "$@"
}
container_write() {
  docker exec -i -u 0 "$web_container" tee "$1" >/dev/null
}
container_decode() {
  encoded="$1"
  target="$2"
  sed -e 's/^{"data":"//' -e 's/"}$//' "$encoded" | base64 -d | docker exec -i -u 0 "$web_container" tee "$target" >/dev/null
}
verify_live_targets() {
  container_run test -f "$page_path" || fail 'missing live WorkWise product page'
  container_run test -f "$canonical_page_path" || fail 'missing live RailWise AI product page'
  container_run test -f "$include_path" || fail 'missing live WorkWise product include'
  container_run test -f "$json_path" || fail 'missing live WorkWise product manifest'
  container_run grep -Fq '$workwiseManifest = rw_workwise_manifest();' "$page_path" || fail 'live product page marker was not recognized'
  if ! container_run grep -Fq '$workwiseManifest = rw_workwise_manifest();' "$canonical_page_path" \
    && ! container_run grep -Fq "require __DIR__ . '/../workwise/index.php';" "$canonical_page_path"; then
    fail 'live canonical product page marker was not recognized'
  fi
  container_run grep -Fq 'function rw_workwise_manifest()' "$include_path" || fail 'live product include marker was not recognized'
  container_run grep -Fq '"releaseChannel": "stable"' "$json_path" || fail 'live product manifest marker was not recognized'
}
release_root="$1"
version="$2"
deploy_id="$3"
operation="$4"
previous_digest="$5"
next_digest="$6"
case "$release_root" in /*/downloads/workwise) ;; *) exit 64 ;; esac
stage="/tmp/workwise-product-deploy-$deploy_id/payload"
case "$stage" in /tmp/workwise-product-deploy-*/payload) ;; *) exit 64 ;; esac

discover_runtime
case "$operation" in
  deploy-manifest|rollback-manifest)
    ${MANIFEST_TRANSACTION}
    ;;
  full) ;;
  *) exit 64 ;;
esac
verify_live_targets
python3 - "$web_container" <<'PY'
import re, subprocess, sys
result = subprocess.run(['docker', 'exec', '-u', '0', sys.argv[1], 'nginx', '-T'], capture_output=True, text=True)
if result.returncode:
    raise SystemExit('Could not inspect effective website routing')
parts = re.split(r'^# configuration file (.+):\s*$', result.stdout + result.stderr, flags=re.M)
for index in range(1, len(parts), 2):
    source, content = parts[index:index+2]
    if re.search(r'\bserver_name\s+[^;]*\bwww[.]railwise[.]cn\b[^;]*;', content):
        print('Website routing source:', source)
        depth = 0
        in_target_server = False
        for line in content.splitlines():
            if depth == 0 and re.match(r'\s*server\s*\{', line):
                in_target_server = False
            if re.search(r'\bserver_name\s+[^;]*\bwww[.]railwise[.]cn\b[^;]*;', line):
                in_target_server = True
            if in_target_server and re.match(r'\s*(?:server_name|root|alias|location|fastcgi_pass|fastcgi_cache|fastcgi_cache_valid|try_files|fastcgi_param\s+SCRIPT_FILENAME)\b', line):
                print('Active host directive:', line.strip())
            depth += line.count('{') - line.count('}')
            if depth == 0:
                in_target_server = False
        for line in content.splitlines():
            if re.match(r'\s*(?:root|alias|fastcgi_cache|fastcgi_cache_valid|fastcgi_cache_key|try_files|fastcgi_param\s+SCRIPT_FILENAME)\s', line):
                print('Website routing:', line.strip())
PY
backup="$(dirname "$site_root")/.workwise-product-backups/$deploy_id"
case "$backup" in /www/audit-releases/audit-*/.workwise-product-backups/*|/www/releases/*/.workwise-product-backups/*) ;; *) exit 64 ;; esac

test -s "$stage/products/workwise/index.php" || fail 'missing staged product page'
test -s "$stage/products/railwise-ai/index.php" || fail 'missing staged canonical product page'
test -s "$stage/includes/workwise_product.php" || fail 'missing staged product include'
test -s "$stage/data/workwise-product.json" || fail 'missing staged product manifest'
printf 'Validated staged and live WorkWise website paths.\n'
printf 'Derived the unique WorkWise targets from the approved document root.\n'

docker exec -i "$php_container" php -l < "$stage/products/workwise/index.php" >/dev/null || fail 'product page PHP lint failed'
docker exec -i "$php_container" php -l < "$stage/products/railwise-ai/index.php" >/dev/null || fail 'canonical product page PHP lint failed'
docker exec -i "$php_container" php -l < "$stage/includes/workwise_product.php" >/dev/null || fail 'product include PHP lint failed'
docker exec -i "$php_container" php -r '$p=json_decode(stream_get_contents(STDIN), true); if (!is_array($p) || ($p["version"] ?? "") !== $argv[1]) { exit(65); }' -- "$version" < "$stage/data/workwise-product.json" || fail 'product manifest JSON/version validation failed'
printf 'Validated PHP syntax, JSON and exact WorkWise version.\n'

container_run install -d -m 700 "$backup" || fail 'could not create backup directory'
container_run cp -p "$page_path" "$backup/product-page.php" || fail 'could not back up product page'
container_run cp -p "$canonical_page_path" "$backup/canonical-product-page.php" || fail 'could not back up canonical product page'
container_run cp -p "$include_path" "$backup/workwise_product.php" || fail 'could not back up product include'
container_run cp -p "$json_path" "$backup/workwise-product.json" || fail 'could not back up product manifest'
if container_run test -d "$site_root/products/screenshots/workwise"; then
  container_run cp -R "$site_root/products/screenshots/workwise" "$backup/screenshots" || fail 'could not back up product screenshots'
fi
screenshot_names=''
for encoded in "$stage"/products/screenshots/workwise/*.json; do
  [ -f "$encoded" ] || continue
  screenshot_names="$screenshot_names$(basename "$encoded" .json)\n"
done
printf '%b' "$screenshot_names" | container_write "$backup/deployed-screenshots.txt"

restore_screenshots() {
  container_run test -f "$backup/deployed-screenshots.txt" || return 0
  if container_run test -d "$backup/screenshots"; then
    container_run install -d -m 755 "$site_root/products/screenshots/workwise"
  fi
  while IFS= read -r image; do
    [[ "$image" =~ ^[A-Za-z0-9._-]+\.(png|jpe?g|webp)$ ]] || continue
    if container_run test -f "$backup/screenshots/$image"; then
      container_run cp -p "$backup/screenshots/$image" "$site_root/products/screenshots/workwise/$image"
    elif container_run test -f "$site_root/products/screenshots/workwise/$image"; then
      container_run rm -f "$site_root/products/screenshots/workwise/$image"
    fi
  done < <(container_run cat "$backup/deployed-screenshots.txt")
}

stage_replacement() {
  live="$1"
  source="$2"
  next="$live.workwise-next"
  container_run cp -p "$live" "$next" || fail 'could not create metadata-preserving next file'
  container_write "$next" < "$source" || fail 'could not write next file'
}
stage_replacement "$include_path" "$stage/includes/workwise_product.php"
stage_replacement "$json_path" "$stage/data/workwise-product.json"
stage_replacement "$page_path" "$stage/products/workwise/index.php"
stage_replacement "$canonical_page_path" "$stage/products/railwise-ai/index.php"
printf 'Created server backup and next-version files.\n'

committed=0
rollback() {
  if [ "$committed" -eq 0 ]; then
    if container_run test -f "$backup/product-page.php"; then container_run cp -p "$backup/product-page.php" "$page_path"; fi
    if container_run test -f "$backup/canonical-product-page.php"; then container_run cp -p "$backup/canonical-product-page.php" "$canonical_page_path"; fi
    if container_run test -f "$backup/workwise_product.php"; then container_run cp -p "$backup/workwise_product.php" "$include_path"; fi
    if container_run test -f "$backup/workwise-product.json"; then container_run cp -p "$backup/workwise-product.json" "$json_path"; fi
    if container_run test -d "$backup/screenshots"; then
      container_run install -d -m 755 "$site_root/products/screenshots/workwise"
    fi
    restore_screenshots
    container_run rm -f "$page_path.workwise-next" "$canonical_page_path.workwise-next" "$include_path.workwise-next" "$json_path.workwise-next"
  fi
}
trap rollback EXIT HUP INT TERM
container_run mv -f "$include_path.workwise-next" "$include_path"
container_run mv -f "$json_path.workwise-next" "$json_path"
container_run mv -f "$page_path.workwise-next" "$page_path"
container_run mv -f "$canonical_page_path.workwise-next" "$canonical_page_path"
container_run install -d -m 755 "$site_root/products/screenshots/workwise"
for encoded in "$stage"/products/screenshots/workwise/*.json; do
  [ -f "$encoded" ] || continue
  image_name="$(basename "$encoded" .json)"
  container_decode "$encoded" "$site_root/products/screenshots/workwise/$image_name"
done
for relative in products/workwise/index.php products/railwise-ai/index.php includes/workwise_product.php data/workwise-product.json; do
  expected="$(sha256sum "$stage/$relative" | cut -d ' ' -f 1)"
  actual="$(container_run sha256sum "$site_root/$relative" | cut -d ' ' -f 1)"
  php_actual="$(docker exec "$php_container" sha256sum "$site_root/$relative" | cut -d ' ' -f 1)"
  [ "$actual" = "$expected" ] || fail "web file digest mismatch: $relative"
  [ "$php_actual" = "$expected" ] || fail "PHP file digest mismatch: $relative"
  printf 'Verified web/PHP file SHA-256: %s %s\n' "$relative" "$actual"
done
actual_version="$(docker exec "$php_container" php -r 'require $argv[1]; echo rw_workwise_manifest()["version"];' -- "$include_path")"
[ "$actual_version" = "$version" ] || fail "PHP manifest returned version $actual_version, expected $version"
printf 'Verified PHP manifest version: %s\n' "$actual_version"
committed=1
trap - EXIT HUP INT TERM
printf 'Deployed WorkWise product page %s with a server-side backup.\n' "$version"
`

const ROLLBACK_SCRIPT = String.raw`
set -euo pipefail
fail() { printf 'WorkWise product page rollback error: %s\n' "$1" >&2; exit 1; }
discover_web_container() {
  host_www_root='/opt/1panel/1panel/www'
  container_www_root='/www'
  case "$release_root" in
    "$host_www_root"/sites/www.railwise.cn/index/downloads/workwise) ;;
    *) fail 'website release root is not the approved railwise.cn document root' ;;
  esac
  web_container=''
  web_count=0
  for candidate in $(docker ps -q); do
    image="$(docker inspect --format '{{.Config.Image}}' "$candidate" 2>/dev/null || true)"
    if case "$image" in 1panel/openresty:*|*/1panel/openresty:*) true ;; *) false ;; esac \
      && docker inspect --format '{{range .Mounts}}{{println .Source .Destination .RW}}{{end}}' "$candidate" 2>/dev/null \
        | grep -Fqx "$host_www_root $container_www_root true"; then
      web_container="$candidate"
      web_count=$((web_count + 1))
    fi
  done
  [ "$web_count" -eq 1 ] || fail "expected one writable railwise.cn web mount, found $web_count"
  php_container=''
  php_count=0
  for candidate in $(docker ps -q); do
    image="$(docker inspect --format '{{.Config.Image}}' "$candidate" 2>/dev/null || true)"
    case "$image" in 1panel-php-fpm:*|*/1panel-php-fpm:*) php_container="$candidate"; php_count=$((php_count + 1)) ;; esac
  done
  [ "$php_count" -eq 1 ] || fail "expected one website PHP runtime, found $php_count"
  nginx_dump="$(mktemp)"
  docker exec -u 0 "$web_container" nginx -T > "$nginx_dump" 2>&1 || fail 'could not inspect the active WorkWise website document root'
  roots="$(python3 - "$nginx_dump" <<'PY'
${NGINX_VHOST_ROOTS_PYTHON}
PY
)"
  rm -f "$nginx_dump"
  [ -n "$roots" ] || fail 'could not discover the active WorkWise website document root'
  site_root=''
  root_count=0
  while IFS= read -r candidate_root; do
    [ -n "$candidate_root" ] || continue
    if docker exec -u 0 "$web_container" test -f "$candidate_root/products/workwise/index.php" \
      && docker exec -u 0 "$web_container" test -f "$candidate_root/includes/workwise_product.php" \
      && docker exec -u 0 "$web_container" test -f "$candidate_root/data/workwise-product.json" \
      && docker exec -u 0 "$web_container" test -f "$candidate_root/products/railwise-ai/index.php" \
      && docker exec "$php_container" test -f "$candidate_root/products/workwise/index.php" \
      && docker exec "$php_container" test -f "$candidate_root/products/railwise-ai/index.php"; then
      site_root="$candidate_root"; root_count=$((root_count + 1))
    fi
  done <<EOF_ROOTS
$roots
EOF_ROOTS
  [ "$root_count" -eq 1 ] || fail "expected one active www.railwise.cn document root, found $root_count"
}
container_run() {
  docker exec -u 0 "$web_container" "$@"
}
release_root="$1"
deploy_id="$2"
case "$release_root" in /*/downloads/workwise) ;; *) exit 64 ;; esac
discover_web_container
page_path="$site_root/products/workwise/index.php"
canonical_page_path="$site_root/products/railwise-ai/index.php"
include_path="$site_root/includes/workwise_product.php"
json_path="$site_root/data/workwise-product.json"
backup="$(dirname "$site_root")/.workwise-product-backups/$deploy_id"
case "$backup" in /www/audit-releases/audit-*/.workwise-product-backups/*|/www/releases/*/.workwise-product-backups/*) ;; *) exit 64 ;; esac
container_run test -s "$backup/product-page.php"
container_run test -s "$backup/workwise_product.php"
container_run test -s "$backup/workwise-product.json"
container_run cp -p "$backup/product-page.php" "$page_path"
if container_run test -s "$backup/canonical-product-page.php"; then
  container_run cp -p "$backup/canonical-product-page.php" "$canonical_page_path"
fi
container_run cp -p "$backup/workwise_product.php" "$include_path"
container_run cp -p "$backup/workwise-product.json" "$json_path"
if container_run test -d "$backup/screenshots"; then
  container_run install -d -m 755 "$site_root/products/screenshots/workwise"
fi
container_run test -f "$backup/deployed-screenshots.txt"
while IFS= read -r image; do
  [[ "$image" =~ ^[A-Za-z0-9._-]+\.(png|jpe?g|webp)$ ]] || continue
  if container_run test -f "$backup/screenshots/$image"; then
    container_run cp -p "$backup/screenshots/$image" "$site_root/products/screenshots/workwise/$image"
  elif container_run test -f "$site_root/products/screenshots/workwise/$image"; then
    container_run rm -f "$site_root/products/screenshots/workwise/$image"
  fi
done < <(container_run cat "$backup/deployed-screenshots.txt")
printf 'Rolled back WorkWise product page from the server-side backup.\n'
`

function copyToStage(config, localPath, remotePath) {
  execFileSync('scp', [
    '-P', config.port,
    '-i', config.keyPath,
    '-o', 'BatchMode=yes',
    '-o', 'IdentitiesOnly=yes',
    '-o', 'ConnectTimeout=15',
    '-o', 'ConnectionAttempts=2',
    '-o', 'StrictHostKeyChecking=yes',
    '-o', `UserKnownHostsFile=${config.knownHostsPath}`,
    localPath,
    `${config.user}@${config.host}:${remotePath}`
  ], { stdio: 'inherit', timeout: 5 * 60_000, killSignal: 'SIGKILL' })
}

function deploy(sourceDirectory, version, deployId) {
  const validated = validateSource(sourceDirectory, version, true)
  const config = readSshConfig()
  const stage = runRemote(config, PREPARE_SCRIPT, [config.releaseRoot, deployId]).trim()
  if (stage !== `/tmp/workwise-product-deploy-${deployId}/payload`) {
    throw new Error('Remote deployment stage was not recognized.')
  }
  for (const file of validated.files) {
    if (file.relative.startsWith('products/screenshots/workwise/')) continue
    copyToStage(config, file.source, `${stage}/${file.relative}`)
  }
  const encodedScreenshots = validated.files.filter((file) => file.relative.startsWith('products/screenshots/workwise/'))
  const temporaryEncoded = []
  try {
    for (const file of encodedScreenshots) {
      const imageName = basename(file.source)
      const encodedPath = `/tmp/workwise-product-${deployId}-${imageName}.json`
      writeFileSync(encodedPath, JSON.stringify({ data: readFileSync(file.source).toString('base64') }))
      temporaryEncoded.push(encodedPath)
      copyToStage(config, encodedPath, `${stage}/products/screenshots/workwise/${imageName}.json`)
    }
  } finally {
    for (const encodedPath of temporaryEncoded) {
      try { execFileSync('rm', ['-f', encodedPath]) } catch {
        // Best-effort cleanup must preserve any original upload failure.
      }
    }
  }
  process.stdout.write(runRemote(config, DEPLOY_SCRIPT, [config.releaseRoot, version, deployId, 'full', '', '']))
}

async function runManifestCommand(command, source, version, flags) {
  const path = resolve(source, 'data/workwise-product.json')
  const manifest = validateManifest(path, version)
  if (manifest.schemaVersion !== 1 || manifest.releaseChannel !== 'stable' || !/^[a-f0-9]{40}$/.test(manifest.releaseCommit)) {
    throw new Error('Product manifest requires a Stable release and its exact commit.')
  }
  for (const entry of manifest.platforms) {
    const officialPath = `/downloads/railwise-ai/channels/stable/releases/v${version}/${entry.file}`
    const githubUrl = `https://github.com/railwise-cn/railwise-ai/releases/download/v${version}/${entry.file}`
    if (entry.url !== officialPath || entry.downloadUrl !== githubUrl || entry.mirrorSha256 !== entry.sha256 ||
      !Number.isSafeInteger(entry.sizeBytes) || entry.sizeBytes < 1 || !Number.isFinite(Date.parse(entry.mirrorVerifiedAt))) {
      throw new Error(`Invalid published installer identity: ${entry.file}.`)
    }
  }
  if (command === 'validate') return
  if (command === 'verify-public') {
    await verifyProductPublication(manifest)
    const report = runRemote(readSshConfig(), String.raw`
set -eu
audit_root=/home/ubuntu/railwise-ops/website-audit
if [ ! -f "$audit_root/website-ops-check.py" ]; then
  echo "Optional remote website-ops-check.py is not installed at $audit_root; skipping host-local audit script."
  exit 0
fi
python3 "$audit_root/website-ops-check.py" || [ "$?" -eq 1 ]
python3 - "$audit_root/logs/latest.json" <<'PY'
import json, sys
checks = json.load(open(sys.argv[1], encoding='utf-8'))['checks']
for prefix in ('page-integrity:', 'redirect:', 'updater-'):
    group = [item for item in checks if item['name'].startswith(prefix)]
    if not group or any(item['ok'] is not True for item in group):
        raise SystemExit('Incomplete or failed official website audit: ' + prefix)
PY
`, [])
    process.stdout.write(report)
    console.log('Official website integrity, redirect and updater audit passed.')
    return
  }
  const deployId = normalizeToken(requireFlag(flags, 'deploy-id'), 'deploy id')
  const config = readSshConfig()
  const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
  const nextDigest = digest(readFileSync(path))
  if (command === 'rollback') {
    return process.stdout.write(runRemote(config, DEPLOY_SCRIPT, [config.releaseRoot, version, deployId, 'rollback-manifest', '', nextDigest]))
  }
  if (command !== 'deploy') throw new Error(`Unknown manifest deployment command: ${command}`)

  const response = await fetch('https://www.railwise.cn/data/workwise-product.json', {
    cache: 'no-store', signal: AbortSignal.timeout(15_000)
  })
  if (!response.ok) throw new Error(`Public product manifest returned HTTP ${response.status}.`)
  const current = Buffer.from(await response.arrayBuffer())
  const previous = JSON.parse(current.toString('utf8'))
  if (previous.releaseChannel !== 'stable' || !/^\d+\.\d+\.\d+$/.test(previous.version)) {
    throw new Error('Could not establish the current Stable product manifest.')
  }
  const currentParts = previous.version.split('.').map(Number)
  const targetParts = version.split('.').map(Number)
  const firstDifference = currentParts.findIndex((part, index) => part !== targetParts[index])
  if (firstDifference >= 0 && currentParts[firstDifference] > targetParts[firstDifference]) {
    throw new Error('Current product version is newer than the requested release.')
  }
  const stage = runRemote(config, PREPARE_SCRIPT, [config.releaseRoot, deployId]).trim()
  if (stage !== `/tmp/workwise-product-deploy-${deployId}/payload`) throw new Error('Remote deployment stage was not recognized.')
  copyToStage(config, path, `${stage}/data/workwise-product.json`)
  process.stdout.write(runRemote(config, DEPLOY_SCRIPT, [config.releaseRoot, version, deployId, 'deploy-manifest', digest(current), nextDigest]))
}

function rollback(deployId) {
  const config = readSshConfig()
  process.stdout.write(runRemote(config, ROLLBACK_SCRIPT, [config.releaseRoot, deployId]))
}

async function verifyPublic(sourceDirectory, version) {
  const { manifest } = validateSource(sourceDirectory, version, true)
  await verifyProductPublication(manifest)
}

const { command, flags } = parseArgs(process.argv.slice(2))
const source = requireFlag(flags, 'source')
const version = normalizeVersion(requireFlag(flags, 'version'))
const mode = flags.get('mode') || 'full'
if (!['full', 'content-only', 'manifest-only'].includes(mode)) throw new Error(`Invalid mode: ${mode}`)

if (mode === 'manifest-only') {
  await runManifestCommand(command, source, version, flags)
} else if (mode === 'content-only') {
  validateSource(source, version, false)
  await runContentCommand({
    command, source, sourceSha: requireFlag(flags, 'source-sha'),
    deployId: flags.get('deploy-id'),
    output: flags.get('output'),
    config: command === 'validate' ? undefined : readSshConfig(),
    transport: { runRemote, copyToStage }
  })
} else if (command === 'validate') {
  validateSource(source, version)
  console.log(`Validated WorkWise website source for ${version}.`)
} else if (command === 'deploy') {
  deploy(source, version, normalizeToken(requireFlag(flags, 'deploy-id'), 'deploy id'))
} else if (command === 'rollback') {
  rollback(normalizeToken(requireFlag(flags, 'deploy-id'), 'deploy id'))
} else if (command === 'verify-public') {
  await verifyPublic(source, version)
} else {
  throw new Error(`Unknown command: ${command || '<empty>'}`)
}
