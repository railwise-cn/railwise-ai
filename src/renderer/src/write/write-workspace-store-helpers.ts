import {
  DEFAULT_WRITE_INLINE_COMPLETION_DEBOUNCE_MS,
  DEFAULT_WRITE_INLINE_COMPLETION_MAX_TOKENS,
  DEFAULT_WRITE_INLINE_COMPLETION_MIN_ACCEPT_SCORE,
  DEFAULT_WRITE_INLINE_COMPLETION_MODEL,
  DEFAULT_WRITE_INLINE_LONG_COMPLETION_DEBOUNCE_MS,
  DEFAULT_WRITE_INLINE_LONG_COMPLETION_MAX_TOKENS,
  DEFAULT_WRITE_INLINE_LONG_COMPLETION_MIN_ACCEPT_SCORE,
  DEFAULT_WRITE_KNOWLEDGE_API_BASE_URL,
  DEFAULT_WRITE_KNOWLEDGE_PUBLIC_BASE_URL,
  LEGACY_WRITE_KNOWLEDGE_API_BASE_URL,
  DEFAULT_WRITE_WORKSPACE_ROOT,
  normalizeWriteInlineCompletionModel,
  resolveWriteInlineCompletionApiKey,
  resolveWriteInlineCompletionBaseUrl,
  resolveWriteInlineCompletionModel,
  type AppSettingsV1,
  type WriteInlineCompletionSettingsV1,
  type WriteKnowledgeBaseSettingsV1,
  type WriteSettingsV1
} from '@shared/app-settings'
import type { WorkspaceEntry } from '@shared/workspace-file'
import { normalizeComposerModelForProvider } from '@shared/default-composer-models'
import { isWriteImageFilePath, isWriteWorkspaceEntry, isWriteWorkspaceFilePath } from '@shared/write-text-file'
import i18n from '../i18n'
import type { WriteEditorSelectionState } from '../components/write/WriteMarkdownEditor'
import {
  canonicalComparablePath,
  normalizeWorkspaceSlash,
  stripWorkspacePathPrefix,
  workspacePathsEqual,
  workspacePathStartsWith
} from '../lib/workspace-file-key'
import {
  readBrowserStorageItem,
  removeBrowserStorageItem,
  writeBrowserStorageItem
} from '../lib/browser-storage'
import type { WritePreviewMode, WriteWorkspaceState } from './write-workspace-store-types'

export const WRITE_PREVIEW_MODE_KEY = 'workwise.write.preview-mode'
export const WRITE_ASSISTANT_OPEN_KEY = 'workwise.write.assistant-open'
export const WRITE_ASSISTANT_MODEL_KEY = 'workwise.write.assistant-model'
export const WRITE_ASSISTANT_SELECTION_KEY = 'workwise.write.assistant-selection.v1'
const DEFAULT_WRITE_ASSISTANT_MODEL = 'auto'

export function readStoredPreviewMode(): WritePreviewMode {
  const raw = readBrowserStorageItem(WRITE_PREVIEW_MODE_KEY)
  // Default to the unified rendered editing view ('live'). Legacy 'rich',
  // 'split', and 'preview' values migrate cleanly to 'live'; 'source' is
  // preserved only when the user explicitly switched to Markdown source.
  return raw === 'source' ? 'source' : 'live'
}

export function readStoredAssistantOpen(): boolean {
  // Writing starts in a document-first layout.  The assistant is still one
  // click away, but it should not consume the editor's horizontal space until
  // the user asks for it (or quotes a selection).
  return readBrowserStorageItem(WRITE_ASSISTANT_OPEN_KEY) === '1'
}

export function readStoredAssistantModel(): string {
  const selection = readStoredAssistantSelection()
  if (selection) return selection.model
  return normalizeComposerModelForProvider(
    readBrowserStorageItem(WRITE_ASSISTANT_MODEL_KEY)?.trim() || DEFAULT_WRITE_ASSISTANT_MODEL
  )
}

export function readStoredAssistantSelection(): { model: string; providerId?: string } | null {
  try {
    const value = JSON.parse(readBrowserStorageItem(WRITE_ASSISTANT_SELECTION_KEY) || 'null')
    if (value?.version !== 1 || typeof value.model !== 'string' ||
      (value.providerId !== undefined && typeof value.providerId !== 'string')) return null
    const providerId = typeof value.providerId === 'string' && value.providerId.trim()
      ? value.providerId.trim()
      : undefined
    const model = normalizeComposerModelForProvider(value.model, providerId)
    return { model, ...(providerId ? { providerId } : {}) }
  } catch { return null }
}

export function normalizePath(value: string): string {
  return normalizeWorkspaceSlash(value)
}

export function pathsEqual(a: string, b: string): boolean {
  return workspacePathsEqual(a, b)
}

export function commonPrefixLength(a: string, b: string): number {
  const max = Math.min(a.length, b.length)
  let index = 0
  while (index < max && a.charCodeAt(index) === b.charCodeAt(index)) index += 1
  return index
}


export function compactWorkspaceRoots(values: string[]): string[] {
  const seen = new Set<string>()
  const roots: string[] = []
  for (const value of values) {
    const normalized = normalizePath(value.trim())
    const key = canonicalComparablePath(normalized)
    if (!normalized || seen.has(key)) continue
    seen.add(key)
    roots.push(normalized)
  }
  return roots
}

export function normalizeWriteSettings(settings?: Partial<WriteSettingsV1> | null): {
  defaultWorkspaceRoot: string
  activeWorkspaceRoot: string
  workspaces: string[]
  inlineCompletion: WriteInlineCompletionSettingsV1
  knowledgeBase: WriteKnowledgeBaseSettingsV1
} {
  const defaultWorkspaceRoot = normalizePath(settings?.defaultWorkspaceRoot || DEFAULT_WRITE_WORKSPACE_ROOT)
  const activeWorkspaceRoot = normalizePath(settings?.activeWorkspaceRoot || defaultWorkspaceRoot)
  const workspaces = compactWorkspaceRoots([
    defaultWorkspaceRoot,
    activeWorkspaceRoot,
    ...(Array.isArray(settings?.workspaces) ? settings.workspaces : [])
  ])
  const rawInlineCompletion = (settings?.inlineCompletion ?? {}) as Partial<WriteInlineCompletionSettingsV1>
  const rawKnowledgeBase = (settings?.knowledgeBase ?? {}) as Partial<WriteKnowledgeBaseSettingsV1>
  const debounceMs = Number(rawInlineCompletion.debounceMs)
  const longDebounceMs = Number(rawInlineCompletion.longDebounceMs)
  const minAcceptScore = Number(rawInlineCompletion.minAcceptScore)
  const longMinAcceptScore = Number(rawInlineCompletion.longMinAcceptScore)
  const maxTokens = Number(rawInlineCompletion.maxTokens)
  const longMaxTokens = Number(rawInlineCompletion.longMaxTokens)
  const model = normalizeWriteInlineCompletionModel(rawInlineCompletion.model)
  const rawModel = typeof rawInlineCompletion.model === 'string' ? rawInlineCompletion.model.trim() : ''
  return {
    defaultWorkspaceRoot,
    activeWorkspaceRoot: workspaces.includes(activeWorkspaceRoot) ? activeWorkspaceRoot : defaultWorkspaceRoot,
    workspaces: workspaces.length > 0 ? workspaces : [defaultWorkspaceRoot],
    knowledgeBase: {
      enabled: rawKnowledgeBase.enabled !== false,
      mode: 'hybrid',
      apiBaseUrl: (() => {
        const raw = rawKnowledgeBase.apiBaseUrl?.trim().replace(/\/+$/, '') ?? ''
        return !raw || raw.toLowerCase() === LEGACY_WRITE_KNOWLEDGE_API_BASE_URL
          ? DEFAULT_WRITE_KNOWLEDGE_API_BASE_URL
          : raw
      })(),
      publicBaseUrl: rawKnowledgeBase.publicBaseUrl?.trim().replace(/\/+$/, '') || DEFAULT_WRITE_KNOWLEDGE_PUBLIC_BASE_URL
    },
    inlineCompletion: {
      enabled: rawInlineCompletion.enabled !== false,
      retrievalEnabled: rawInlineCompletion.retrievalEnabled !== false,
      longCompletionEnabled: rawInlineCompletion.longCompletionEnabled !== false,
      inheritProvider: typeof rawInlineCompletion.inheritProvider === 'boolean'
        ? rawInlineCompletion.inheritProvider
        : !rawInlineCompletion.providerId?.trim(),
      providerId: rawInlineCompletion.providerId?.trim() || '',
      apiKey: rawInlineCompletion.apiKey?.trim() || '',
      baseUrl: rawInlineCompletion.baseUrl?.trim() || '',
      inheritModel: typeof rawInlineCompletion.inheritModel === 'boolean'
        ? rawInlineCompletion.inheritModel
        : !rawModel || rawModel === DEFAULT_WRITE_INLINE_COMPLETION_MODEL,
      model,
      debounceMs: Number.isFinite(debounceMs)
        ? Math.max(150, Math.min(5_000, Math.round(debounceMs)))
        : DEFAULT_WRITE_INLINE_COMPLETION_DEBOUNCE_MS,
      longDebounceMs: Number.isFinite(longDebounceMs)
        ? Math.max(1_000, Math.min(15_000, Math.round(longDebounceMs)))
        : DEFAULT_WRITE_INLINE_LONG_COMPLETION_DEBOUNCE_MS,
      minAcceptScore: Number.isFinite(minAcceptScore)
        ? Math.max(0.1, Math.min(0.95, minAcceptScore))
        : DEFAULT_WRITE_INLINE_COMPLETION_MIN_ACCEPT_SCORE,
      longMinAcceptScore: Number.isFinite(longMinAcceptScore)
        ? Math.max(0.1, Math.min(0.95, longMinAcceptScore))
        : DEFAULT_WRITE_INLINE_LONG_COMPLETION_MIN_ACCEPT_SCORE,
      maxTokens: Number.isFinite(maxTokens)
        ? Math.max(16, Math.min(512, Math.round(maxTokens)))
        : DEFAULT_WRITE_INLINE_COMPLETION_MAX_TOKENS,
      longMaxTokens: Number.isFinite(longMaxTokens)
        ? Math.max(64, Math.min(1_024, Math.round(longMaxTokens)))
        : DEFAULT_WRITE_INLINE_LONG_COMPLETION_MAX_TOKENS
    }
  }
}

export function withResolvedInlineCompletionSettings(
  write: {
    defaultWorkspaceRoot: string
    activeWorkspaceRoot: string
    workspaces: string[]
    inlineCompletion: WriteInlineCompletionSettingsV1
    knowledgeBase: WriteKnowledgeBaseSettingsV1
  },
  settings: Pick<AppSettingsV1, 'provider' | 'agents' | 'write'>
): {
  defaultWorkspaceRoot: string
  activeWorkspaceRoot: string
  workspaces: string[]
  inlineCompletion: WriteInlineCompletionSettingsV1
  knowledgeBase: WriteKnowledgeBaseSettingsV1
} {
  return {
    ...write,
    inlineCompletion: {
      ...write.inlineCompletion,
      apiKey: resolveWriteInlineCompletionApiKey(settings as never),
      baseUrl: resolveWriteInlineCompletionBaseUrl(settings as never),
      model: resolveWriteInlineCompletionModel(settings as never)
    }
  }
}

export function writeBasenameFromPath(value: string): string {
  const normalized = normalizePath(value)
  const parts = normalized.split('/').filter(Boolean)
  return parts[parts.length - 1] || normalized
}

export function writeDirnameFromPath(value: string): string {
  const normalized = normalizePath(value)
  const index = normalized.lastIndexOf('/')
  if (index <= 0) return normalized
  return normalized.slice(0, index)
}

export function writeJoinPath(base: string, next: string): string {
  if (!base) return next
  return `${normalizePath(base)}/${next.replace(/^\/+/, '')}`
}

export function writeRelativeToWorkspace(workspaceRoot: string, filePath: string): string {
  const stripped = workspaceRoot ? stripWorkspacePathPrefix(filePath, workspaceRoot) : null
  if (stripped !== null) return stripped
  return writeBasenameFromPath(filePath)
}

function legacyKeyVariants(prefix: string, workspaceRoot: string): string[] {
  const canonical = `${prefix}${canonicalComparablePath(workspaceRoot)}`
  const normalized = normalizePath(workspaceRoot)
  const variants = new Set<string>([canonical, `${prefix}${normalized}`])
  if (/^[a-zA-Z]:\//.test(normalized)) {
    const upper = `${normalized[0]!.toUpperCase()}${normalized.slice(1)}`
    const lower = `${normalized[0]!.toLowerCase()}${normalized.slice(1)}`
    variants.add(`${prefix}${upper}`)
    variants.add(`${prefix}${lower}`)
  }
  return [...variants]
}

export function activeFileStorageKey(workspaceRoot: string): string {
  return `kun.write.active-file:${canonicalComparablePath(workspaceRoot)}`
}

export function rememberActiveFile(workspaceRoot: string, nextPath: string | null): void {
  if (!workspaceRoot.trim()) return
  const key = activeFileStorageKey(workspaceRoot)
  const allKeys = legacyKeyVariants('kun.write.active-file:', workspaceRoot)
  if (nextPath) {
    writeBrowserStorageItem(key, nextPath)
    for (const candidate of allKeys) {
      if (candidate !== key) removeBrowserStorageItem(candidate)
    }
  } else {
    for (const candidate of allKeys) {
      removeBrowserStorageItem(candidate)
    }
  }
}

export function readRememberedActiveFile(workspaceRoot: string): string {
  for (const candidate of legacyKeyVariants('kun.write.active-file:', workspaceRoot)) {
    const value = readBrowserStorageItem(candidate)
    if (value) return value
  }
  return ''
}

type WriteWorkspaceSession = Pick<WriteWorkspaceState, 'tabs' | 'activeTabId' | 'recentlyClosedTabs' | 'recentlyOpenedTabs'>

export function workspaceSessionStorageKey(workspaceRoot: string): string {
  return `workwise.write.document-session.v1:${canonicalComparablePath(workspaceRoot)}`
}

export function rememberWorkspaceSession(workspaceRoot: string, state: WriteWorkspaceSession): void {
  if (!workspaceRoot.trim()) return
  // Persist document identities only. Markdown remains authoritative on disk.
  const key = workspaceSessionStorageKey(workspaceRoot)
  writeBrowserStorageItem(key, JSON.stringify({ version: 1, ...state }))
  for (const candidate of legacyKeyVariants('workwise.write.document-session.v1:', workspaceRoot)) {
    if (candidate !== key) removeBrowserStorageItem(candidate)
  }
}

export function readWorkspaceSession(workspaceRoot: string): WriteWorkspaceSession | null {
  try {
    let serialized: string | null = null
    for (const candidate of legacyKeyVariants('workwise.write.document-session.v1:', workspaceRoot)) {
      const value = readBrowserStorageItem(candidate)
      if (value) {
        serialized = value
        break
      }
    }
    const raw = JSON.parse(serialized || 'null')
    if (raw?.version !== 1 || !Array.isArray(raw.tabs)) return null
    const safePath = (value: unknown): value is string => typeof value === 'string' &&
      workspacePathStartsWith(value, workspaceRoot) &&
      !normalizePath(value).split('/').some((part) => part === '.' || part === '..') && isWriteWorkspaceFilePath(value)
    const kindForPath = (path: string): 'text' | 'image' => isWriteImageFilePath(path) ? 'image' : 'text'
    const seen = new Set<string>()
    const tabs = raw.tabs.filter((tab: { path?: unknown }) => {
      if (!safePath(tab?.path)) return false
      const keyForTab = canonicalComparablePath(tab.path)
      if (seen.has(keyForTab)) return false
      seen.add(keyForTab)
      return true
    }).map((tab: { path: string; pinned?: boolean; openedAt?: number }) => ({
      id: normalizePath(tab.path), path: normalizePath(tab.path), kind: kindForPath(tab.path),
      pinned: tab.pinned === true, openedAt: Number.isFinite(tab.openedAt) ? tab.openedAt! : 0
    }))
    const matchedActiveTab = typeof raw.activeTabId === 'string'
      ? tabs.find((tab: { id: string }) => pathsEqual(tab.id, raw.activeTabId))
      : undefined
    return {
      tabs,
      activeTabId: matchedActiveTab?.id ?? tabs[0]?.id ?? null,
      recentlyClosedTabs: Array.isArray(raw.recentlyClosedTabs) ? raw.recentlyClosedTabs
        .filter((tab: { path?: unknown }) => safePath(tab?.path)).slice(0, 12)
        .map((tab: { path: string; closedAt?: number }) => ({ path: normalizePath(tab.path), kind: kindForPath(tab.path), closedAt: Number.isFinite(tab.closedAt) ? tab.closedAt! : 0 })) : [],
      recentlyOpenedTabs: Array.isArray(raw.recentlyOpenedTabs) ? raw.recentlyOpenedTabs
        .filter((tab: { path?: unknown }) => safePath(tab?.path)).slice(0, 50)
        .map((tab: { path: string; openedAt?: number }) => ({ path: normalizePath(tab.path), kind: kindForPath(tab.path), openedAt: Number.isFinite(tab.openedAt) ? tab.openedAt! : 0 })) : []
    }
  } catch { return null }
}

export function emptySelection(): WriteEditorSelectionState {
  return { text: '', ranges: [], charCount: 0 }
}

export function formatWriteImageLoadError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.includes('No handler registered for')
    ? i18n.t('common:writeImageRestartRequired')
    : message
}

export function isMissingImageIpc(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return message.includes('No handler registered for') ||
    message.includes('readWorkspaceImage is not a function')
}

export function imageMimeTypeFromPath(path: string): string {
  const lower = path.toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.bmp')) return 'image/bmp'
  if (lower.endsWith('.avif')) return 'image/avif'
  if (lower.endsWith('.ico')) return 'image/x-icon'
  if (lower.endsWith('.svg')) return 'image/svg+xml'
  return ''
}

export function filterWriteEntries(entries: WorkspaceEntry[]): WorkspaceEntry[] {
  return entries.filter(isWriteWorkspaceEntry)
}

export function initialState(): Pick<
  WriteWorkspaceState,
  | 'workspaceRoot'
  | 'rootDirectory'
  | 'entriesByDir'
  | 'expandedDirs'
  | 'loadingDirs'
  | 'treeError'
  | 'activeFilePath'
  | 'activeFileKind'
  | 'tabs'
  | 'activeTabId'
  | 'recentlyClosedTabs'
  | 'recentlyOpenedTabs'
  | 'fileContent'
  | 'imageDataUrl'
  | 'imageMimeType'
  | 'fileSize'
  | 'fileTruncated'
  | 'documentRevision'
  | 'documentBaselineKnown'
  | 'documentConflict'
  | 'fileError'
  | 'fileLoading'
  | 'saveStatus'
  | 'saveRevision'
  | 'guiUpdateInstallPending'
  | 'selection'
  | 'quotedSelections'
  | 'recentEdits'
> {
  return {
    workspaceRoot: '',
    rootDirectory: '',
    entriesByDir: {},
    expandedDirs: new Set(),
    loadingDirs: {},
    treeError: null,
    activeFilePath: null,
    activeFileKind: null,
    tabs: [],
    activeTabId: null,
    recentlyClosedTabs: [],
    recentlyOpenedTabs: [],
    fileContent: '',
    imageDataUrl: '',
    imageMimeType: '',
    fileSize: 0,
    fileTruncated: false,
    documentRevision: null,
    documentBaselineKnown: false,
    documentConflict: null,
    fileError: null,
    fileLoading: false,
    saveStatus: 'saved',
    saveRevision: 0,
    guiUpdateInstallPending: false,
    selection: emptySelection(),
    quotedSelections: [],
    recentEdits: []
  }
}
