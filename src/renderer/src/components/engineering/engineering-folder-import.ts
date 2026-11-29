/**
 * Engineering folder / multi-file batch helpers:
 * - Recursively read dropped project directories (`webkitGetAsEntry`)
 * - Automatically extract real engineering project names from parent folders
 *   (`webkitRelativePath` or Electron `window.workwise.getPathForFile(file)`)
 *   so importing `XX区间CPIII控制网/y7.suc` names the project `XX区间CPIII控制网`,
 *   NEVER overwriting the project name with a single station code like `y7`.
 */

const GENERIC_FOLDER_NAMES = new Set([
  'desktop',
  'downloads',
  'documents',
  'tmp',
  'temp',
  'users',
  'home',
  'volumes',
  '桌面',
  '下载',
  '文稿',
  '文档',
  '我的文档'
])

const INNER_SUBFOLDER_NAMES = new Set([
  'raw',
  'data',
  'obs',
  'observations',
  'suc',
  'in2',
  'gsi',
  '原始数据',
  '原始观测',
  '原始观测数据',
  '01_原始观测数据',
  '外业数据',
  '外业观测',
  '手簿数据',
  '测量数据'
])

function cleanSegment(segment: string): string {
  return segment.trim().replace(/^[\\/]+|[\\/]+$/g, '')
}

function isMeaningfulFolderName(name: string): boolean {
  const lower = name.trim().toLowerCase()
  if (!lower || lower.length < 2) return false
  if (/^[a-z]:$/i.test(lower)) return false
  if (GENERIC_FOLDER_NAMES.has(lower)) return false
  return true
}

function getNativeFilePath(file: File): string | null {
  try {
    const win = typeof window !== 'undefined' ? (window as unknown as { workwise?: { getPathForFile?: (f: File) => string } }) : undefined
    const p = win?.workwise?.getPathForFile?.(file)
    return typeof p === 'string' && p.trim().length > 0 ? p.trim() : null
  } catch {
    return null
  }
}

/**
 * Infer a meaningful engineering project name from a folder import or multi-file
 * selection without naming a multi-station project after a single station file (`y7.suc` -> `y7`).
 */
export function inferEngineeringProjectNameFromFiles(
  files: readonly File[],
  explicitFolderName?: string
): string | null {
  if (!files.length) return null

  if (explicitFolderName && isMeaningfulFolderName(explicitFolderName)) {
    return explicitFolderName.trim().slice(0, 120)
  }

  // 1. Check `webkitRelativePath` (present when selected via `<input webkitdirectory />`)
  for (const file of files) {
    const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath
    if (rel && rel.includes('/')) {
      const parts = rel.split('/').map(cleanSegment).filter(Boolean)
      if (parts.length >= 2) {
        const rootFolder = parts[0]!
        if (INNER_SUBFOLDER_NAMES.has(rootFolder.toLowerCase()) && parts.length >= 3 && isMeaningfulFolderName(parts[1]!)) {
          return parts[1]!.slice(0, 120)
        }
        if (isMeaningfulFolderName(rootFolder) && !INNER_SUBFOLDER_NAMES.has(rootFolder.toLowerCase())) {
          return rootFolder.slice(0, 120)
        }
      }
    }
  }

  // 2. Check native filesystem path via Electron preload (`window.workwise.getPathForFile`)
  const firstNativePath = getNativeFilePath(files[0]!)
  if (firstNativePath) {
    const segments = firstNativePath.split(/[\\/]/).map(cleanSegment).filter(Boolean)
    // segments[segments.length - 1] is the filename; parent is segments[segments.length - 2]
    if (segments.length >= 2) {
      const parent = segments[segments.length - 2]!
      const grandParent = segments.length >= 3 ? segments[segments.length - 3]! : ''
      if (INNER_SUBFOLDER_NAMES.has(parent.toLowerCase()) && grandParent && isMeaningfulFolderName(grandParent)) {
        return grandParent.slice(0, 120)
      }
      if (isMeaningfulFolderName(parent) && !INNER_SUBFOLDER_NAMES.has(parent.toLowerCase())) {
        return parent.slice(0, 120)
      }
    }
  }

  // 3. Fallback when parent folder is Desktop/Downloads or unavailable (e.g. unit tests)
  const sucCount = files.filter((f) => /\.suc$/i.test(f.name)).length
  if (sucCount > 1) {
    return `CPIII轨道控制网工程（${sucCount}站）`
  }
  if (files.length > 1) {
    return `测量控制网工程（${files.length}个文件）`
  }

  // Single file: give a clear engineering title instead of bare station code
  const singleStem = files[0]!.name.replace(/\.[^.]+$/, '').trim()
  if (/\.suc$/i.test(files[0]!.name) && /^[a-z0-9_-]{1,8}$/i.test(singleStem)) {
    return `CPIII控制网测站（${singleStem}）`
  }
  if (/\.in1$/i.test(files[0]!.name)) {
    return `${singleStem || '高程水准控制网'}`
  }
  if (/\.in2$/i.test(files[0]!.name)) {
    return `${singleStem || '平面控制网'}`
  }
  return singleStem ? singleStem.slice(0, 120) : null
}

/**
 * Determine whether a file selection should enter the unified Dual-Network
 * Control-Network Package workflow (`/v1/engineering/survey/projects/:id/package/import`).
 */
export function shouldImportAsControlNetworkPackage(
  files: readonly File[],
  isFolderImport = false
): boolean {
  if (!files.length) return false
  if (files.some((f) => /\.(?:suc|in2|in1|gsi|dat|m5|sdr|sdr20|sdr33|rw5|raw|xyo)$/i.test(f.name))) {
    return true
  }
  if (isFolderImport && files.length >= 1) {
    return true
  }
  return false
}

type WebkitEntry = {
  isFile: boolean
  isDirectory: boolean
  name: string
  fullPath?: string
  file?: (success: (file: File) => void, error?: (err: unknown) => void) => void
  createReader?: () => {
    readEntries: (success: (entries: WebkitEntry[]) => void, error?: (err: unknown) => void) => void
  }
}

async function readEntryRecursively(entry: WebkitEntry, out: File[], depth = 0): Promise<void> {
  if (depth > 8 || out.length >= 256) return
  if (entry.name.startsWith('.') || entry.name === 'node_modules') return
  if (entry.isFile && typeof entry.file === 'function') {
    await new Promise<void>((resolve) => {
      entry.file!(
        (file) => {
          out.push(file)
          resolve()
        },
        () => resolve()
      )
    })
    return
  }
  if (entry.isDirectory && typeof entry.createReader === 'function') {
    const reader = entry.createReader()
    while (out.length < 256) {
      const batch = await new Promise<WebkitEntry[]>((resolve) => {
        reader.readEntries(
          (entries) => resolve(entries ?? []),
          () => resolve([])
        )
      })
      if (!batch.length) break
      for (const child of batch) {
        await readEntryRecursively(child, out, depth + 1)
      }
    }
  }
}

/**
 * Extract all files (and top-level folder name when a directory is dropped)
 * from a DragEvent `DataTransfer`.
 */
export async function extractDroppedFilesAndFolderName(
  dataTransfer: DataTransfer | null | undefined
): Promise<{ files: File[]; folderName?: string; isDirectoryDrop: boolean }> {
  if (!dataTransfer) return { files: [], isDirectoryDrop: false }

  const items = Array.from(dataTransfer.items ?? [])
  const entries = items
    .map((item) => ((item as DataTransferItem & { webkitGetAsEntry?: () => unknown }).webkitGetAsEntry?.() ?? null) as WebkitEntry | null)
    .filter((entry): entry is WebkitEntry => entry !== null)

  const dirEntries = entries.filter((entry) => entry.isDirectory)
  if (dirEntries.length > 0) {
    const collected: File[] = []
    for (const entry of entries) {
      await readEntryRecursively(entry, collected, 0)
    }
    return {
      files: collected,
      folderName: dirEntries[0]!.name,
      isDirectoryDrop: true
    }
  }

  return {
    files: Array.from(dataTransfer.files ?? []),
    isDirectoryDrop: false
  }
}
