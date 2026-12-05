import { clipboard } from 'electron'
import {
  mkdir,
  open as openFile,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  unlink,
  writeFile
} from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { relocateDocumentSidecars } from './write-document-service'
import { readWriteImageResource } from './write-image-resource'
import { invalidateWriteDocumentIndex } from './write-document-index'
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type {
  WorkspaceClipboardImageSavePayload,
  WorkspaceClipboardImageSaveResult,
  ClipboardImageReadResult,
  WorkspaceDirectoryCreatePayload,
  WorkspaceDirectoryCreateResult,
  WorkspaceDirectoryListResult,
  WorkspaceDirectoryTarget,
  WorkspaceEntryDeletePayload,
  WorkspaceEntryDeleteResult,
  WorkspaceEntryRenamePayload,
  WorkspaceEntryRenameResult,
  WorkspaceFileCreatePayload,
  WorkspaceFileCreateResult,
  WorkspaceFileReadResult,
  WorkspaceFileResolveResult,
  WorkspaceFileTarget,
  WorkspaceFileWritePayload,
  WorkspaceFileWriteResult,
  WorkspaceImageReadResult,
  WorkspacePptxReadPayload,
  WorkspacePptxReadResult,
  WorkspacePptxSavePayload,
  WorkspacePptxSaveResult
} from '../../shared/workspace-file'
import {
  canonicalPath,
  compareWorkspaceEntries,
  expandHomePath,
  extensionFromName,
  normalizePathSeparators,
  normalizeUserPath,
  pathExists,
  resolveOpenTargetPath,
  resolveTargetPathWithinWorkspace,
  resolveWorkspaceDirectory,
  validateEntryName
} from './workspace-paths'
import { recheckContainedParent, resolveContainedPath } from './canonical-containment'
import { atomicWriteFile } from './durable-file'
import { inspectOfficeArchive } from './office-archive-security'

const MAX_FILE_PREVIEW_BYTES = 1_500_000
const MAX_IMAGE_PREVIEW_BYTES = 12 * 1024 * 1024
const MAX_PPTX_BYTES = 200 * 1024 * 1024
const WORKSPACE_IMAGE_DIR = 'img'

function requiredWorkspaceRoot(workspaceRoot?: string): string {
  const value = workspaceRoot?.trim()
  if (!value) throw new Error('Workspace root is required for file mutations.')
  return resolve(expandHomePath(value))
}

const WORKSPACE_IMAGE_MIME_BY_EXT = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.bmp', 'image/bmp'],
  ['.avif', 'image/avif'],
  ['.ico', 'image/x-icon'],
  ['.svg', 'image/svg+xml']
])

export async function listWorkspaceDirectory(
  payload: WorkspaceDirectoryTarget
): Promise<WorkspaceDirectoryListResult> {
  try {
    const root = await resolveWorkspaceDirectory(payload)
    const entries = await readdir(root, { withFileTypes: true })
    const normalized = entries
      .filter((entry) => entry.name !== '.DS_Store')
      .map((entry) => ({
        name: entry.name,
        path: join(root, entry.name),
        type: entry.isDirectory() ? ('directory' as const) : ('file' as const),
        ext: entry.isDirectory() ? '' : extensionFromName(entry.name)
      }))
      .sort(compareWorkspaceEntries)

    return { ok: true, root, entries: normalized }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

export function decodeWorkspaceTextBuffer(bytes: Uint8Array): string | null {
  if (bytes.length >= 2) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) {
      return new TextDecoder('utf-16le').decode(bytes.subarray(2))
    }
    if (bytes[0] === 0xfe && bytes[1] === 0xff) {
      return new TextDecoder('utf-16be').decode(bytes.subarray(2))
    }
  }
  if (bytes.includes(0)) {
    return null
  }
  const trimmed =
    bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
      ? bytes.subarray(3)
      : bytes
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(trimmed)
  } catch {
    try {
      return new TextDecoder('gb18030').decode(trimmed)
    } catch {
      return Buffer.from(trimmed).toString('utf8')
    }
  }
}

export async function readWorkspaceFile(payload: WorkspaceFileTarget): Promise<WorkspaceFileReadResult> {
  try {
    const targetPath = await resolveOpenTargetPath(payload.path, payload.workspaceRoot)
    const fileInfo = await stat(targetPath)
    if (fileInfo.isDirectory()) {
      return { ok: false, message: 'Cannot preview a directory.' }
    }

    const maxBytes = Math.min(fileInfo.size, MAX_FILE_PREVIEW_BYTES)
    const handle = await openFile(targetPath, 'r')
    try {
      const buffer = Buffer.alloc(maxBytes)
      const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0)
      const bytes = buffer.subarray(0, bytesRead)
      const content = decodeWorkspaceTextBuffer(bytes)
      if (content === null) {
        return { ok: false, message: 'This file appears to be binary and cannot be previewed.' }
      }

      const truncated = fileInfo.size > MAX_FILE_PREVIEW_BYTES
      const sha256 = truncated ? undefined : createHash('sha256').update(bytes).digest('hex')
      return {
        ok: true,
        path: targetPath,
        content,
        size: fileInfo.size,
        truncated,
        ...(sha256 ? { sha256 } : {}),
        ...(payload.line ? { line: payload.line } : {}),
        ...(payload.column ? { column: payload.column } : {})
      }
    } finally {
      await handle.close()
    }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function readWorkspacePptx(
  payload: WorkspacePptxReadPayload
): Promise<WorkspacePptxReadResult> {
  try {
    const workspaceRoot = requiredWorkspaceRoot(payload.workspaceRoot)
    const targetPath = await resolveContainedPath({
      root: workspaceRoot,
      target: payload.path,
      mustExist: true,
      expect: 'file',
      rejectFinalLink: true
    })
    if (extname(targetPath).toLowerCase() !== '.pptx') {
      return { ok: false, message: '仅支持打开 .pptx 演示文稿文件。' }
    }
    const info = await stat(targetPath)
    if (info.size === 0 || info.size > MAX_PPTX_BYTES) {
      return { ok: false, message: 'PPTX 文件为空或超出内置预览大小上限（200 MB）。' }
    }
    const bytes = await readFile(targetPath)
    if (bytes.byteLength < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
      return { ok: false, message: 'PPTX 文件格式无效。' }
    }
    inspectOfficeArchive(bytes)
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    return {
      ok: true,
      path: targetPath,
      bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
      sha256,
      byteSize: bytes.byteLength
    }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function saveWorkspacePptx(
  payload: WorkspacePptxSavePayload
): Promise<WorkspacePptxSaveResult> {
  try {
    const workspaceRoot = requiredWorkspaceRoot(payload.workspaceRoot)
    const targetPath = await resolveContainedPath({
      root: workspaceRoot,
      target: payload.path,
      mustExist: true,
      expect: 'file',
      rejectFinalLink: true
    })
    if (extname(targetPath).toLowerCase() !== '.pptx') {
      return { ok: false, message: '仅支持保存 .pptx 演示文稿文件。' }
    }
    const buffer = Buffer.from(payload.bytes)
    if (buffer.byteLength < 4 || buffer.byteLength > MAX_PPTX_BYTES || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
      return { ok: false, message: '待保存的 PPTX 数据无效或超出大小上限。' }
    }
    inspectOfficeArchive(buffer)
    await atomicWriteFile(targetPath, buffer, {
      async beforeReplace() {
        await recheckContainedParent(workspaceRoot, targetPath)
        const existingBytes = await readFile(targetPath)
        const currentSha = createHash('sha256').update(existingBytes).digest('hex')
        if (currentSha !== payload.expectedSha256) {
          throw new Error('PPTX 文件已在外部被修改，请刷新后再保存。')
        }
      }
    })
    invalidateWriteDocumentIndex(workspaceRoot)
    const nextSha = createHash('sha256').update(buffer).digest('hex')
    return {
      ok: true,
      path: targetPath,
      sha256: nextSha,
      byteSize: buffer.byteLength
    }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
      ...(error instanceof Error && error.message.includes('已在外部被修改') ? { conflict: true } : {})
    }
  }
}

export async function readWorkspaceImage(
  payload: WorkspaceFileTarget
): Promise<WorkspaceImageReadResult> {
  try {
    if (payload.workspaceRoot?.trim()) {
      // This IPC receives a filesystem path, while the shared image reader takes
      // a Markdown URL. Expand ~ first and encode the path so literal %, # and ? stay literal.
      const expandedRoot = resolve(expandHomePath(payload.workspaceRoot))
      const expandedTarget = resolve(expandedRoot, expandHomePath(payload.path))
      const src = pathToFileURL(expandedTarget).href
      const resource = await readWriteImageResource({
        src,
        sourcePath: join(expandedRoot, '.railwise-image-source.md'),
        workspaceRoot: expandedRoot
      })
      if (!resource) return { ok: false, message: 'This image cannot be previewed. Use a local workspace image without active SVG content or symbolic links.' }
      return { ok: true, path: resource.path, dataUrl: `data:${resource.mimeType};base64,${resource.data.toString('base64')}`, mimeType: resource.mimeType, size: resource.data.length }
    }
    const targetPath = await resolveOpenTargetPath(payload.path, payload.workspaceRoot)
    const fileInfo = await stat(targetPath)
    if (fileInfo.isDirectory()) {
      return { ok: false, message: 'Cannot preview a directory.' }
    }
    if (fileInfo.size > MAX_IMAGE_PREVIEW_BYTES) {
      return { ok: false, message: 'This image is too large to preview.' }
    }

    const ext = extensionFromName(targetPath).toLowerCase()
    const mimeType = WORKSPACE_IMAGE_MIME_BY_EXT.get(ext)
    if (!mimeType) {
      return { ok: false, message: 'This image type is not supported in Write mode.' }
    }

    const bytes = await readFile(targetPath)
    return {
      ok: true,
      path: targetPath,
      dataUrl: `data:${mimeType};base64,${bytes.toString('base64')}`,
      mimeType,
      size: fileInfo.size
    }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function writeWorkspaceFile(
  payload: WorkspaceFileWritePayload
): Promise<WorkspaceFileWriteResult> {
  try {
    const workspaceRoot = requiredWorkspaceRoot(payload.workspaceRoot)
    const targetPath = await resolveTargetPathWithinWorkspace(payload.path, payload.workspaceRoot)
    await mkdir(dirname(targetPath), { recursive: true })
    await recheckContainedParent(workspaceRoot, targetPath)
    const checkExpectedDigest = async (): Promise<void> => {
      if (!payload.expectedSha256) return
      let diskBytes: Buffer
      try {
        diskBytes = await readFile(targetPath)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          throw Object.assign(new Error('File was deleted or moved externally before saving.'), { code: 'ECONFLICT' })
        }
        throw error
      }
      const actualSha = createHash('sha256').update(diskBytes).digest('hex')
      if (actualSha !== payload.expectedSha256) {
        throw Object.assign(new Error('文件已被外部或 Agent 修改，请刷新后再保存以免覆盖他人改动。'), { code: 'ECONFLICT' })
      }
    }
    await checkExpectedDigest()
    await atomicWriteFile(targetPath, payload.content, {
      beforeReplace: async () => {
        await recheckContainedParent(workspaceRoot, targetPath)
        await checkExpectedDigest()
      }
    })
    invalidateWriteDocumentIndex(workspaceRoot)
    const nextSha256 = createHash('sha256').update(payload.content, 'utf8').digest('hex')
    return {
      ok: true,
      path: targetPath,
      savedAt: new Date().toISOString(),
      sha256: nextSha256
    }
  } catch (error) {
    const conflict = typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ECONFLICT'
    return {
      ok: false,
      ...(conflict ? { conflict: true } : {}),
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function createWorkspaceFile(
  payload: WorkspaceFileCreatePayload
): Promise<WorkspaceFileCreateResult> {
  try {
    const workspaceRoot = requiredWorkspaceRoot(payload.workspaceRoot)
    const targetPath = await resolveTargetPathWithinWorkspace(payload.path, payload.workspaceRoot)
    await mkdir(dirname(targetPath), { recursive: true })
    await recheckContainedParent(workspaceRoot, targetPath)
    if (await pathExists(targetPath)) {
      return { ok: false, message: 'File already exists.' }
    }
    await writeFile(targetPath, payload.content ?? '', { encoding: 'utf8', flag: 'wx' })
    invalidateWriteDocumentIndex(workspaceRoot)
    return {
      ok: true,
      path: targetPath,
      createdAt: new Date().toISOString()
    }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function createWorkspaceDirectory(
  payload: WorkspaceDirectoryCreatePayload
): Promise<WorkspaceDirectoryCreateResult> {
  try {
    const workspaceRoot = requiredWorkspaceRoot(payload.workspaceRoot)
    const targetPath = await resolveTargetPathWithinWorkspace(payload.path, payload.workspaceRoot)
    if (await pathExists(targetPath)) {
      return { ok: false, message: 'Directory already exists.' }
    }
    await recheckContainedParent(workspaceRoot, targetPath)
    await mkdir(targetPath)
    return {
      ok: true,
      path: targetPath,
      createdAt: new Date().toISOString()
    }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

function buildWorkspaceImageName(now = new Date()): string {
  const iso = now.toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-')
  return `pasted-image-${iso}-${randomUUID().slice(0, 8)}.png`
}

export async function readClipboardImage(): Promise<ClipboardImageReadResult> {
  try {
    const image = clipboard.readImage()
    if (image.isEmpty()) {
      return { ok: false, message: 'Clipboard does not currently contain an image.' }
    }

    const buffer = image.toPNG()
    if (!buffer.length) {
      return { ok: false, message: 'Clipboard image could not be encoded as PNG.' }
    }

    const size = image.getSize()
    return {
      ok: true,
      name: buildWorkspaceImageName(),
      mimeType: 'image/png',
      dataBase64: buffer.toString('base64'),
      byteSize: buffer.length,
      ...(size.width > 0 ? { width: size.width } : {}),
      ...(size.height > 0 ? { height: size.height } : {})
    }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function saveWorkspaceClipboardImage(
  payload: WorkspaceClipboardImageSavePayload
): Promise<WorkspaceClipboardImageSaveResult> {
  try {
    const workspaceRoot = requiredWorkspaceRoot(payload.workspaceRoot)
    const currentFilePath = await resolveOpenTargetPath(payload.currentFilePath, payload.workspaceRoot, {
      allowBasenameFallback: false
    })
    const image = clipboard.readImage()
    if (image.isEmpty()) {
      return { ok: false, message: 'Clipboard does not currently contain an image.' }
    }

    const buffer = image.toPNG()
    if (!buffer.length) {
      return { ok: false, message: 'Clipboard image could not be encoded as PNG.' }
    }

    const imageDirectory = payload.imageDirectory?.trim() || WORKSPACE_IMAGE_DIR
    const imageDir = await resolveTargetPathWithinWorkspace(imageDirectory, payload.workspaceRoot)
    await mkdir(imageDir, { recursive: true })

    const targetPath = await resolveTargetPathWithinWorkspace(
      join(imageDir, buildWorkspaceImageName()),
      payload.workspaceRoot
    )
    await recheckContainedParent(workspaceRoot, targetPath)
    await atomicWriteFile(targetPath, buffer, {
      beforeReplace: () => recheckContainedParent(workspaceRoot, targetPath)
    })

    return {
      ok: true,
      path: targetPath,
      markdownPath: normalizePathSeparators(relative(dirname(currentFilePath), targetPath)),
      createdAt: new Date().toISOString()
    }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function renameWorkspaceEntry(
  payload: WorkspaceEntryRenamePayload
): Promise<WorkspaceEntryRenameResult> {
  try {
    const workspaceRoot = requiredWorkspaceRoot(payload.workspaceRoot)
    const sourcePath = await resolveTargetPathWithinWorkspace(payload.path, payload.workspaceRoot)
    const sourceInfo = await stat(sourcePath)
    if (sourcePath === await canonicalPath(workspaceRoot)) {
      return { ok: false, message: 'Moving or renaming the workspace root is not supported.' }
    }
    const nextName = validateEntryName(payload.newName)
    const targetDirectory = payload.targetDirectory === undefined
      ? dirname(sourcePath)
      : await resolveWorkspaceDirectory({ workspaceRoot: payload.workspaceRoot, path: payload.targetDirectory })
    const targetPath = await resolveTargetPathWithinWorkspace(
      join(targetDirectory, nextName),
      payload.workspaceRoot
    )
    if (sourcePath === targetPath) {
      return {
        ok: true,
        path: targetPath,
        previousPath: sourcePath,
        renamedAt: new Date().toISOString()
      }
    }
    if (sourceInfo.isDirectory() && targetPath.startsWith(`${sourcePath}${sep}`)) {
      return { ok: false, message: 'A directory cannot be moved into itself or its child directory.' }
    }
    if (await pathExists(targetPath)) {
      return { ok: false, message: 'A file or directory with that name already exists.' }
    }
    await recheckContainedParent(workspaceRoot, sourcePath)
    await recheckContainedParent(workspaceRoot, targetPath)
    await relocateDocumentSidecars({ workspaceRoot, previousPath: sourcePath, path: targetPath })
    await rename(sourcePath, targetPath)
    invalidateWriteDocumentIndex(workspaceRoot)
    return {
      ok: true,
      path: targetPath,
      previousPath: sourcePath,
      renamedAt: new Date().toISOString()
    }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function deleteWorkspaceEntry(
  payload: WorkspaceEntryDeletePayload
): Promise<WorkspaceEntryDeleteResult> {
  try {
    const workspaceRoot = requiredWorkspaceRoot(payload.workspaceRoot)
    const targetPath = await resolveTargetPathWithinWorkspace(payload.path, payload.workspaceRoot)
    const info = await stat(targetPath)
    if (payload.workspaceRoot?.trim()) {
      const workspacePath = await canonicalPath(workspaceRoot)
      if (targetPath === workspacePath) {
        return { ok: false, message: 'Deleting the workspace root is not supported.' }
      }
    }
    await recheckContainedParent(workspaceRoot, targetPath)
    if (info.isDirectory()) {
      await rm(targetPath, { recursive: true })
    } else {
      await unlink(targetPath)
    }
    invalidateWriteDocumentIndex(workspaceRoot)
    return {
      ok: true,
      path: targetPath,
      deletedAt: new Date().toISOString()
    }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function resolveWorkspaceFile(
  payload: WorkspaceFileTarget
): Promise<WorkspaceFileResolveResult> {
  try {
    const normalizedPath = normalizeUserPath(payload.path)
    const expandedPath = expandHomePath(normalizedPath)
    if (!isAbsolute(expandedPath) && !payload.workspaceRoot?.trim()) {
      return {
        ok: false,
        message: 'Workspace root is required to resolve a relative file path.'
      }
    }

    const targetPath = await resolveOpenTargetPath(payload.path, payload.workspaceRoot, {
      allowBasenameFallback: false
    })
    return { ok: true, path: targetPath }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error)
    }
  }
}
