import type { WorkspaceFileTarget } from '@shared/workspace-file'

function isWin32Runtime(): boolean {
  return typeof window !== 'undefined' && window.workwise?.platform === 'win32'
}

export function isWindowsStylePath(value: string): boolean {
  const normalized = value.trim().replaceAll('\\', '/')
  return /^[a-zA-Z]:(?:\/|$)/.test(normalized) || normalized.startsWith('//')
}

export function isWindowsCaseInsensitivePath(path: string, root = ''): boolean {
  return isWindowsStylePath(path) || isWindowsStylePath(root) || isWin32Runtime()
}

export function normalizeWorkspaceSlash(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return ''
  const slashed = trimmed.replaceAll('\\', '/')
  const isUnc = slashed.startsWith('//')
  const collapsed = isUnc
    ? `//${slashed.slice(2).replace(/\/+/g, '/')}`
    : slashed.replace(/\/+/g, '/')
  const isAbsolute = collapsed.startsWith('/') || /^[a-zA-Z]:(?:\/|$)/.test(collapsed)
  const withoutDotPrefix = isAbsolute
    ? collapsed
    : collapsed.replace(/^(?:\.\/)+/, '')
  if (withoutDotPrefix === '/' || /^[a-zA-Z]:\/$/.test(withoutDotPrefix)) {
    return withoutDotPrefix
  }
  return withoutDotPrefix.replace(/\/+$/, '')
}

export function workspacePathStartsWith(target: string, dirPrefix: string): boolean {
  const normalizedTarget = normalizeWorkspaceSlash(target)
  const normalizedDir = normalizeWorkspaceSlash(dirPrefix)
  if (!normalizedTarget || !normalizedDir) return false
  const prefix = normalizedDir.endsWith('/') ? normalizedDir : `${normalizedDir}/`
  const ci = isWindowsCaseInsensitivePath(normalizedTarget, normalizedDir)
  return ci
    ? normalizedTarget.toLowerCase().startsWith(prefix.toLowerCase())
    : normalizedTarget.startsWith(prefix)
}

export function stripWorkspacePathPrefix(target: string, dirPrefix: string): string | null {
  if (!workspacePathStartsWith(target, dirPrefix)) return null
  const normalizedTarget = normalizeWorkspaceSlash(target)
  const normalizedDir = normalizeWorkspaceSlash(dirPrefix)
  const prefixLength = normalizedDir.endsWith('/') ? normalizedDir.length : normalizedDir.length + 1
  return normalizedTarget.slice(prefixLength)
}

export function workspacePathsEqual(left: string, right: string): boolean {
  const a = normalizeWorkspaceSlash(left)
  const b = normalizeWorkspaceSlash(right)
  if (a === b) return true
  if (!a || !b) return false
  return isWindowsCaseInsensitivePath(a, b) ? a.toLowerCase() === b.toLowerCase() : false
}

export function canonicalComparablePath(value: string): string {
  const normalized = normalizeWorkspaceSlash(value)
  return isWindowsCaseInsensitivePath(normalized) ? normalized.toLowerCase() : normalized
}

export function canonicalWorkspaceRelativePath(rawPath: string, rawRoot = ''): string {
  const normalizedPath = normalizeWorkspaceSlash(rawPath)
  if (!normalizedPath) return ''
  const stripped = rawRoot ? stripWorkspacePathPrefix(normalizedPath, rawRoot) : null
  return stripped !== null ? normalizeWorkspaceSlash(stripped) : normalizedPath
}

export function canonicalFileTargetKey(
  target: WorkspaceFileTarget,
  fallbackWorkspaceRoot = ''
): string {
  const effectiveRoot = normalizeWorkspaceSlash(target.workspaceRoot || fallbackWorkspaceRoot)
  const relativeOrPath = canonicalWorkspaceRelativePath(target.path, effectiveRoot)
  const ci = isWindowsCaseInsensitivePath(target.path, effectiveRoot)
  const rootKey = ci ? effectiveRoot.toLowerCase() : effectiveRoot
  const pathKey = ci ? relativeOrPath.toLowerCase() : relativeOrPath
  return `${rootKey}::${pathKey}`
}

export function sameWorkspaceFileTarget(
  left: WorkspaceFileTarget | null | undefined,
  right: WorkspaceFileTarget | null | undefined,
  fallbackWorkspaceRoot = ''
): boolean {
  if (!left || !right) return false
  return canonicalFileTargetKey(left, fallbackWorkspaceRoot) === canonicalFileTargetKey(right, fallbackWorkspaceRoot)
}
