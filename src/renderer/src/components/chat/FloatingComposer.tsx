import {
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent as ReactClipboardEvent,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
  type ReactNode,
  type Ref
} from 'react'
import {
  Archive,
  BarChart3,
  Check,
  ChevronLeft,
  ChevronRight,
  FileEdit,
  FileText,
  GitFork,
  ImagePlus,
  ListTodo,
  Loader2,
  MessageCircleMore,
  Minimize2,
  Monitor,
  PauseCircle,
  Pencil,
  Plus,
  PlayCircle,
  Plug,
  Puzzle,
  RotateCcw,
  SearchCode,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Target,
  Trash2,
  X,
  type LucideIcon
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { CallableCapabilityChoice, CallableCapabilityReference } from '@shared/callable-capabilities'
import { inferPermissionPreset } from '@shared/permission-presets'
import type { ModelProviderModelGroup } from '@shared/workwise-api'
import type { WorkspaceEntry } from '@shared/workspace-file'
import type { AttachmentReference, ReviewTarget } from '../../agent/types'
import { isChatDocumentAttachment } from '../../lib/attachment-selection'
import { useChatStore } from '../../store/chat-store'
import { refreshTaskState } from '../../store/task-live-store'
import { formatRuntimeError } from '../../lib/format-runtime-error'
import { normalizeWorkspaceRoot } from '../../lib/workspace-path'
import {
  filterWorkspaceFileMentionSuggestions,
  formatComposerFileMentionToken,
  getFileMentionAtCursor,
  relativeWorkspacePath,
  removeComposerFileMentionToken,
  replaceFileMentionInInput,
  type ComposerFileMention,
  type ComposerFileReference,
  type ComposerWorkspaceReference
} from '../../lib/composer-file-references'
import {
  COMPACT_COMMAND_ALIASES,
  getGoalPanelDraftObjective,
  getSkillMentionAtCursor,
  getSlashQuery,
  parseBtwCommand,
  parseCompactCommand,
  parseGoalCommand,
  parseReviewCommand,
  REVIEW_COMMAND_ALIASES,
  type SkillMentionContext,
  type SlashCommand,
  type SlashCommandId
} from './floating-composer-commands'
export { parseBtwCommand, parseCompactCommand, parseGoalCommand, parseReviewCommand } from './floating-composer-commands'
import {
  formatCompactNumber,
  formatCost,
  formatPercent,
  useThreadUsageState
} from '../../hooks/use-thread-usage'
import { GitBranchPicker } from './GitBranchPicker'
import { FloatingComposerAgentPicker } from './FloatingComposerAgentPicker'
import { FloatingComposerAttachments } from './FloatingComposerAttachments'
import {
  FloatingComposerModelPicker,
  type ComposerReasoningEffort
} from './FloatingComposerModelPicker'
import {
  FloatingComposerQueuedMessages,
  type QueuedComposerMessage
} from './FloatingComposerQueuedMessages'
import { CuaLiveControlBar } from './CuaLiveControlBar'
import { CuaComposerPopover } from './CuaComposerPopover'
import { CuaSetupWizardModal, CUA_WIZARD_RESUME_STORAGE_KEY } from '../connectors/CuaSetupWizardModal'
import { cuaDriverStatusStore, useCuaDriverStatus } from '../../lib/cua-driver-status-store'
import {
  type ComposerExecutionSettings
} from './FloatingComposerExecutionPicker'
import { useComposerDraft } from './use-composer-draft'
import { useComposerSuggestionBounds } from './use-composer-suggestion-bounds'
import type { ComposerChangedFile } from '../../lib/composer-change-summary'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import { resolveUsageTokenDisplay } from '../../store/live-usage-projection'

export type { ComposerFileReference } from '../../lib/composer-file-references'
export type { ComposerExecutionSettings } from './FloatingComposerExecutionPicker'

export type ComposerActions = { focus: () => void; pickAttachments: () => void }

type Props = {
  actionsRef?: Ref<ComposerActions>
  replyingToQuestion?: boolean
  variant?: 'default' | 'compact'
  composerMinHeight?: number
  composerMaxHeight?: number
  /**
   * Keep the toolbar on one row even in narrow containers. The Write assistant
   * panel is narrower than the 640px container-query breakpoint that would
   * otherwise stack the "+" button above the model/send controls.
   */
  forceToolbarRow?: boolean
  workspaceRootOverride?: string
  input: string
  setInput: (v: string) => void
  mode: 'plan' | 'agent'
  setMode: (m: 'plan' | 'agent') => void
  busy: boolean
  runtimeReady: boolean
  /** A domain may be waiting for its conversation even while Runtime is online. */
  unavailableReason?: string
  hasActiveThread: boolean
  composerModel: string
  composerProviderId?: string
  composerPickList: string[]
  composerModelGroups?: ModelProviderModelGroup[]
  composerReasoningEffort?: string
  onComposerModelChange: (modelId: string, providerId?: string) => void
  onComposerReasoningEffortChange?: (effort: ComposerReasoningEffort) => void
  agentProfiles?: Array<{
    id: string
    name: string
    role: string
  }>
  activeAgentId?: string
  agentSelectionApplying?: boolean
  onAgentChange?: (agentId: string) => void
  hideModelPicker?: boolean
  modelPickerMode?: 'select' | 'combobox'
  queuedMessages: QueuedComposerMessage[]
  onRemoveQueuedMessage: (id: string) => void
  attachments?: AttachmentReference[]
  attachmentUploadEnabled?: boolean
  attachmentAccept?: string
  isAdditionalAttachment?: (file: File) => boolean
  attachmentUploadBusy?: boolean
  attachmentUploadError?: string | null
  fileReferenceEnabled?: boolean
  fileReferences?: ComposerWorkspaceReference[]
  webAccessAvailable?: boolean
  executionSettings?: ComposerExecutionSettings | null
  executionSettingsApplying?: boolean
  changedFiles?: ComposerChangedFile[]
  changedFileStats?: { added: number; removed: number } | null
  skillsLoading?: boolean
  skillCommands?: Array<{
    id: string
    name: string
    description?: string
    root?: string
    scope?: 'project' | 'global'
    legacy?: boolean
    triggers?: {
      commands?: string[]
      fileTypes?: string[]
      promptPatterns?: string[]
    }
  }>
  callableCapabilities?: CallableCapabilityChoice[]
  selectedCapabilities?: CallableCapabilityChoice[]
  callableCapabilitiesLoading?: boolean
  callableCapabilitiesError?: string | null
  onOpenCapabilities?: () => void
  onSelectCapability?: (choice: CallableCapabilityChoice) => void
  onRemoveCapability?: (reference: CallableCapabilityReference) => void
  onManagePlugins?: () => void
  onPickAttachments?: (files: File[]) => void
  onPasteClipboardImage?: (options?: { silentNoImage?: boolean }) => void | Promise<void>
  onRemoveAttachment?: (id: string) => void
  onRetryAttachment?: (id: string) => void
  onAddFileReference?: (reference: ComposerFileReference) => void
  onRemoveFileReference?: (relativePath: string) => void
  onSend: () => void
  onInterrupt: (options?: { discard?: boolean }) => void
  onPlanCommand?: () => void
  onReviewCommand?: (target: ReviewTarget) => void
  onExecutionSettingsChange?: (patch: Partial<ComposerExecutionSettings>) => void
  onOpenChanges?: () => void
  onReviewChanges?: () => void
  reviewChangesDisabled?: boolean
  /**
   * When set, the `/btw` slash command is offered. It is omitted from
   * side-conversation composers (non-goal: no nested `/btw`).
   */
  onBtwCommand?: (seedText?: string) => void
  /**
   * Hide the `/btw` slash entry (e.g. inside a side conversation).
   */
  hideBtwCommand?: boolean
}

type SkillCommand = NonNullable<Props['skillCommands']>[number]
type ComposerMenu = 'actions' | 'skills' | 'plugins'
type CapabilityCommand = Omit<SlashCommand, 'id' | 'kind'> & {
  id: `capability:${string}`
  kind: 'capability'
  capability: CallableCapabilityChoice
}
type ComposerCommand = SlashCommand | CapabilityCommand

const EMPTY_MODEL_GROUPS: ModelProviderModelGroup[] = []
const EMPTY_ATTACHMENTS: AttachmentReference[] = []
const EMPTY_FILE_REFERENCES: ComposerWorkspaceReference[] = []
const EMPTY_CHANGED_FILES: ComposerChangedFile[] = []
const EMPTY_SKILL_COMMANDS: SkillCommand[] = []
const EMPTY_CAPABILITY_CHOICES: CallableCapabilityChoice[] = []

type ComposerTransferItem = {
  kind?: string
  type?: string
  getAsFile?: () => File | null
}

type WorkspaceFileIndexRecord = {
  files: ComposerFileReference[]
  loadedAt: number
}

type ComposerTransferSource = {
  files?: ArrayLike<File> | null
  items?: ArrayLike<ComposerTransferItem> | null
}

type ComposerClipboardSource = ComposerTransferSource & {
  getData?: (format: string) => string
}

function arrayLikeValues<T>(value: ArrayLike<T> | null | undefined): T[] {
  if (!value) return []
  const out: T[] = []
  for (let index = 0; index < value.length; index += 1) {
    const item = value[index]
    if (item) out.push(item)
  }
  return out
}

function isImageMimeType(value: string | undefined): boolean {
  return value?.toLowerCase().startsWith('image/') === true
}

function imageMimeTypeFromFileName(name: string | undefined): string | undefined {
  const lower = name?.toLowerCase() ?? ''
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.bmp')) return 'image/bmp'
  if (lower.endsWith('.avif')) return 'image/avif'
  if (lower.endsWith('.heic')) return 'image/heic'
  if (lower.endsWith('.heif')) return 'image/heif'
  return undefined
}

function comparablePath(path: string | undefined): string {
  return (path ?? '').replace(/\\/g, '/').replace(/\/+$/g, '').toLowerCase()
}

function isProjectSkillRoot(skillRoot: string | undefined, workspaceRoot: string): boolean {
  const root = comparablePath(skillRoot)
  const workspace = comparablePath(workspaceRoot)
  return Boolean(root && workspace && (root === workspace || root.startsWith(`${workspace}/`)))
}

function isProjectSkill(skill: { root?: string; scope?: 'project' | 'global' }, workspaceRoot: string): boolean {
  return skill.scope === 'project' || (skill.scope !== 'global' && isProjectSkillRoot(skill.root, workspaceRoot))
}

function normalizedImageFile(file: File, mimeTypeHint?: string): File | null {
  const mimeType = isImageMimeType(file.type)
    ? file.type
    : isImageMimeType(mimeTypeHint)
      ? mimeTypeHint
      : imageMimeTypeFromFileName(file.name)
  if (!mimeType) return null
  if (file.type === mimeType) return file
  return new File([file], file.name || 'image', {
    type: mimeType,
    lastModified: file.lastModified
  })
}

const FILE_MENTION_MAX_DEPTH = 6
const FILE_MENTION_MAX_DIRECTORIES = 140
const FILE_MENTION_MAX_FILES = 1200
const FILE_MENTION_CACHE_TTL_MS = 30_000
const FILE_MENTION_IGNORED_DIRS = new Set([
  '.git',
  '.hg',
  '.svn',
  '.next',
  '.turbo',
  'build',
  'coverage',
  'dist',
  'node_modules',
  'out'
])
const FILE_MENTION_TEXT_EXTENSIONS = new Set([
  '.astro',
  '.bash',
  '.c',
  '.cc',
  '.cjs',
  '.cpp',
  '.cs',
  '.css',
  '.csv',
  '.dart',
  '.env',
  '.fish',
  '.go',
  '.h',
  '.hpp',
  '.html',
  '.ini',
  '.java',
  '.js',
  '.json',
  '.jsx',
  '.kt',
  '.less',
  '.lock',
  '.log',
  '.md',
  '.mdx',
  '.mjs',
  '.php',
  '.py',
  '.rb',
  '.rs',
  '.sass',
  '.scss',
  '.sh',
  '.sql',
  '.svelte',
  '.swift',
  '.toml',
  '.ts',
  '.tsx',
  '.txt',
  '.vue',
  '.xml',
  '.yaml',
  '.yml',
  '.zsh'
])
const FILE_MENTION_TEXT_NAMES = new Set([
  '.env',
  '.gitignore',
  'dockerfile',
  'makefile',
  'package-lock.json',
  'pnpm-lock.yaml',
  'readme'
])
const workspaceFileIndexCache = new Map<string, WorkspaceFileIndexRecord | Promise<WorkspaceFileIndexRecord>>()

function isMentionableWorkspaceFile(entry: WorkspaceEntry): boolean {
  if (entry.type !== 'file') return false
  const name = entry.name.toLowerCase()
  if (FILE_MENTION_TEXT_NAMES.has(name)) return true
  if (!entry.ext) return false
  return FILE_MENTION_TEXT_EXTENSIONS.has(entry.ext.toLowerCase())
}

function fileReferenceFromEntry(entry: WorkspaceEntry, workspaceRoot: string): ComposerFileReference {
  const relativePath = relativeWorkspacePath(entry.path, workspaceRoot)
  return {
    path: entry.path,
    relativePath,
    name: entry.name,
    kind: 'file',
    source: 'legacy'
  }
}

async function loadWorkspaceFileIndex(workspaceRoot: string): Promise<WorkspaceFileIndexRecord> {
  const root = workspaceRoot.trim()
  const cached = workspaceFileIndexCache.get(root)
  const now = Date.now()
  if (cached && !(cached instanceof Promise) && now - cached.loadedAt < FILE_MENTION_CACHE_TTL_MS) {
    return cached
  }
  if (cached instanceof Promise) return cached

  const task = (async (): Promise<WorkspaceFileIndexRecord> => {
    const files: ComposerFileReference[] = []
    const queue: Array<{ path: string; depth: number }> = [{ path: root, depth: 0 }]
    let visitedDirectories = 0

    while (
      queue.length > 0 &&
      visitedDirectories < FILE_MENTION_MAX_DIRECTORIES &&
      files.length < FILE_MENTION_MAX_FILES
    ) {
      const current = queue.shift()
      if (!current) break
      visitedDirectories += 1
      const result = await window.workwise.listWorkspaceDirectory({
        workspaceRoot: root,
        path: current.path
      })
      if (!result.ok) continue

      for (const entry of result.entries) {
        if (entry.type === 'directory') {
          if (
            current.depth < FILE_MENTION_MAX_DEPTH &&
            !FILE_MENTION_IGNORED_DIRS.has(entry.name.toLowerCase())
          ) {
            queue.push({ path: entry.path, depth: current.depth + 1 })
          }
          continue
        }
        if (isMentionableWorkspaceFile(entry)) {
          files.push(fileReferenceFromEntry(entry, root))
          if (files.length >= FILE_MENTION_MAX_FILES) break
        }
      }
    }

    return { files, loadedAt: Date.now() }
  })()

  workspaceFileIndexCache.set(root, task)
  try {
    const result = await task
    workspaceFileIndexCache.set(root, result)
    return result
  } catch (error) {
    workspaceFileIndexCache.delete(root)
    throw error
  }
}

export async function loadComposerWorkspaceReferenceSuggestions(input: {
  threadId: string | null
  workspaceRoot: string
  query: string
  allowLegacyFallback: boolean
  runtimeSearch?: typeof rendererRuntimeClient.searchWorkspaceReferences
  legacySearch?: () => Promise<ComposerFileReference[]>
}): Promise<ComposerFileReference[]> {
  const runtimeSearch = input.runtimeSearch ?? rendererRuntimeClient.searchWorkspaceReferences.bind(rendererRuntimeClient)
  const result = await runtimeSearch(input.threadId, input.workspaceRoot, input.query, 20)
  if (result) {
    return result.entries.map((entry) => ({
      path: entry.path,
      relativePath: entry.path,
      name: entry.name,
      kind: entry.kind,
      source: 'runtime'
    }))
  }
  if (input.allowLegacyFallback && input.legacySearch) return input.legacySearch()
  throw new Error('Runtime workspace reference search is unavailable')
}

export function filesFromComposerTransfer(source: ComposerTransferSource): File[] {
  const files = arrayLikeValues(source.files)
  const fileItems = arrayLikeValues(source.items).filter((item) => !item.kind || item.kind === 'file')
  // Prefer the native FileList so the same item is never imported twice, and
  // Electron can still resolve the original on-disk path for documents.
  if (files.length > 0) {
    return files.map((file, index) => normalizedImageFile(file, fileItems.length === files.length ? fileItems[index].type : undefined) ?? file)
  }
  return fileItems.flatMap((item) => {
    const file = item.getAsFile?.()
    return file ? [normalizedImageFile(file, item.type) ?? file] : []
  })
}

function fileCanAttach(file: File, isAdditionalAttachment?: (file: File) => boolean): boolean {
  return isImageMimeType(file.type) || isChatDocumentAttachment(file) || isAdditionalAttachment?.(file) === true
}

export function handleComposerAttachmentPaste({
  canPickAttachment,
  clipboardData,
  preventDefault,
  onPickAttachments,
  onPasteClipboardImage,
  isAdditionalAttachment
}: {
  canPickAttachment: boolean
  clipboardData: ComposerClipboardSource
  preventDefault: () => void
  onPickAttachments?: (files: File[]) => void
  onPasteClipboardImage?: (options?: { silentNoImage?: boolean }) => void | Promise<void>
  isAdditionalAttachment?: (file: File) => boolean
}): boolean {
  if (!canPickAttachment || (!onPickAttachments && !onPasteClipboardImage)) return false
  const plainText = clipboardData.getData?.('text/plain') ?? ''
  const hasPlainText = plainText.length > 0
  const hasRichHtml = Boolean(clipboardData.getData?.('text/html'))
  const files = filesFromComposerTransfer(clipboardData)
  const attachments = files.filter((file) => fileCanAttach(file, isAdditionalAttachment))

  if (attachments.length > 0 && onPickAttachments) {
    // Rich content copied from Excel/Word/WPS/IDE often carries both text/plain
    // and a companion bitmap image. Keep plain text instead of swallowing it,
    // while still attaching non-image files and Finder-copied image files whose
    // plain text is only the image filename(s).
    const allImages = attachments.every((file) => isImageMimeType(file.type))
    const plainMatchesImageFilenames = (() => {
      if (!hasPlainText || hasRichHtml) return false
      const lines = plainText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
      const names = new Set(attachments.map((file) => file.name.trim()).filter(Boolean))
      return lines.length > 0 && names.size > 0 && lines.every((line) => names.has(line))
    })()
    if (!allImages || !hasPlainText || plainMatchesImageFilenames) {
      preventDefault()
      onPickAttachments(attachments)
      return true
    }
    return false
  }
  if (!onPasteClipboardImage || (files.length > 0 && !files.some((file) => isImageMimeType(file.type)))) return false

  // When plain text is present (ordinary text paste or rich spreadsheet/doc copy),
  // never hijack the paste or attach a surprise companion OS clipboard bitmap.
  if (hasPlainText) return false

  preventDefault()
  void onPasteClipboardImage({ silentNoImage: false })
  return true
}

export function formatGoalElapsedSeconds(seconds: number): string {
  const value = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0))
  if (value < 60) return `${value}s`
  const minutes = Math.floor(value / 60)
  const remainingSeconds = value % 60
  if (value < 3600) {
    return remainingSeconds === 0
      ? `${minutes}m`
      : `${minutes}m ${remainingSeconds}s`
  }
  const hours = Math.floor(value / 3600)
  const remainingMinutes = Math.floor((value % 3600) / 60)
  return remainingMinutes === 0
    ? `${hours}h`
    : `${hours}h ${remainingMinutes}m`
}

/** Reveal only within the mounted suggestion list; never scroll the input or page. */
function revealActiveSuggestion(list: HTMLDivElement | null, active = list?.querySelector<HTMLElement>('[data-composer-active="true"]')): void {
  if (!list || list.clientHeight <= 0 || list.offsetHeight <= 0) return
  if (!active) return
  const bounds = list.getBoundingClientRect()
  // BCR includes actual CSS zoom; scrollTop/clientHeight use layout pixels.
  const scale = bounds.height / list.offsetHeight
  if (!Number.isFinite(scale) || scale <= 0) return
  const item = active.getBoundingClientRect()
  const top = bounds.top + list.clientTop * scale
  const bottom = top + list.clientHeight * scale
  const delta = item.top < top ? (item.top - top) / scale
    : item.bottom > bottom ? (item.bottom - bottom) / scale : 0
  list.scrollTop = Math.max(0, Math.min(list.scrollHeight - list.clientHeight, list.scrollTop + delta))
}

function capabilityKey(reference: CallableCapabilityReference): string {
  return `${reference.kind}:${reference.id}`
}

function ComposerActionItem({ label, icon: Icon, disabled, spinning, checked, opensPicker, onClick }: {
  label: string
  icon: LucideIcon
  disabled?: boolean
  spinning?: boolean
  checked?: boolean
  opensPicker?: boolean
  onClick: () => void
}): ReactElement {
  return (
    <button
      type="button"
      role={checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
      aria-checked={checked}
      tabIndex={-1}
      disabled={disabled}
      onClick={onClick}
      className="ds-no-drag flex min-h-9 w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink focus:bg-ds-hover focus:text-ds-ink disabled:cursor-not-allowed disabled:opacity-45"
    >
      <Icon className={`h-4 w-4 shrink-0 ${spinning ? 'animate-spin' : ''}`} strokeWidth={1.8} />
      <span className="min-w-0 flex-1 break-words">{label}</span>
      {checked ? <Check className="h-4 w-4 shrink-0 text-accent" aria-hidden /> : null}
      {opensPicker ? <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden /> : null}
    </button>
  )
}

function moveComposerOption(current: number, options: ComposerCommand[], step: 1 | -1): number {
  const count = options.length
  for (let offset = 1; offset <= count; offset++) {
    const index = (current + count + step * offset) % count
    if (!options[index].disabled) return index
  }
  return current
}

export function FloatingComposer({
  actionsRef,
  replyingToQuestion = false,
  variant = 'default',
  composerMinHeight = 36,
  composerMaxHeight = 176,
  forceToolbarRow = false,
  workspaceRootOverride,
  input,
  setInput,
  mode,
  setMode,
  busy,
  runtimeReady,
  unavailableReason,
  hasActiveThread,
  composerModel,
  composerProviderId,
  composerPickList,
  composerModelGroups = EMPTY_MODEL_GROUPS,
  composerReasoningEffort,
  onComposerModelChange,
  onComposerReasoningEffortChange,
  agentProfiles = [],
  activeAgentId = 'general',
  agentSelectionApplying = false,
  onAgentChange,
  hideModelPicker = false,
  modelPickerMode = 'select',
  queuedMessages,
  onRemoveQueuedMessage,
  attachments = EMPTY_ATTACHMENTS,
  attachmentUploadEnabled = false,
  attachmentAccept = '.pdf,.docx,.xlsx,.pptx,.txt,.md,.markdown,.csv,image/png,image/jpeg,image/gif,image/webp',
  isAdditionalAttachment,
  attachmentUploadBusy = false,
  attachmentUploadError = null,
  fileReferenceEnabled = false,
  fileReferences = EMPTY_FILE_REFERENCES,
  executionSettings = null,
  executionSettingsApplying = false,
  changedFiles = EMPTY_CHANGED_FILES,
  changedFileStats = null,
  skillCommands = EMPTY_SKILL_COMMANDS,
  skillsLoading = false,
  callableCapabilities = EMPTY_CAPABILITY_CHOICES,
  selectedCapabilities = EMPTY_CAPABILITY_CHOICES,
  callableCapabilitiesLoading = false,
  callableCapabilitiesError = null,
  onOpenCapabilities,
  onSelectCapability,
  onRemoveCapability,
  onManagePlugins,
  onPickAttachments,
  onPasteClipboardImage,
  onRemoveAttachment,
  onRetryAttachment,
  onAddFileReference,
  onRemoveFileReference,
  onSend,
  onInterrupt,
  onPlanCommand,
  onReviewCommand,
  onExecutionSettingsChange,
  onOpenChanges,
  onReviewChanges,
  reviewChangesDisabled = false,
  onBtwCommand,
  hideBtwCommand = false
}: Props): ReactElement {
  const { t, i18n } = useTranslation('common')
  const route = useChatStore((s) => s.route)
  const workspaceRoot = useChatStore((s) => s.workspaceRoot)
  const activeThreadId = useChatStore((s) => s.activeThreadId)
  const usageRefreshKey = useChatStore((s) => s.usageRefreshKey)
  const liveUsage = useChatStore((s) => activeThreadId ? s.liveUsageByThreadId?.[activeThreadId] ?? null : null)
  const threads = useChatStore((s) => s.threads)
  const compactActiveThread = useChatStore((s) => s.compactActiveThread)
  const forkActiveThread = useChatStore((s) => s.forkActiveThread)
  const archiveThread = useChatStore((s) => s.archiveThread)
  const activeThreadGoal = useChatStore((s) => s.activeThreadGoal)
  const setActiveThreadGoal = useChatStore((s) => s.setActiveThreadGoal)
  const setActiveThreadGoalStatus = useChatStore((s) => s.setActiveThreadGoalStatus)
  const clearActiveThreadGoal = useChatStore((s) => s.clearActiveThreadGoal)
  const clawChannels = useChatStore((s) => s.clawChannels)
  const activeClawChannelId = useChatStore((s) => s.activeClawChannelId)
  const compact = variant === 'compact'
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const activeClawChannel = useMemo(
    () => clawChannels.find((channel) => channel.id === activeClawChannelId) ?? null,
    [activeClawChannelId, clawChannels]
  )
  const activeThreadWorkspace = activeThreadId
    ? threads.find((thread) => thread.id === activeThreadId)?.workspace
    : ''
  const activeThread = activeThreadId
    ? threads.find((thread) => thread.id === activeThreadId) ?? null
    : null
  const activeThreadArchived = activeThread?.archived === true
  const showThreadUsageFooter = !compact && route === 'chat' && Boolean(activeThreadId) && runtimeReady
  const threadUsageState = useThreadUsageState(
    activeThreadId,
    showThreadUsageFooter,
    `${activeThread?.updatedAt ?? ''}:${busy ? 'busy' : 'idle'}:${usageRefreshKey}`
  )
  const threadUsage = threadUsageState.usage
  const usageTokenDisplay = resolveUsageTokenDisplay(
    threadUsage?.totalTokens ?? null,
    liveUsage,
    busy
  )
  const effectiveWorkspaceRoot = normalizeWorkspaceRoot(activeThreadWorkspace || workspaceRootOverride || workspaceRoot)
  const clawAgentName =
    activeClawChannel?.agentProfile.name.trim()
    || activeClawChannel?.label.trim()
    || t('clawEmptyHeroFallbackName')
  const clawHasInboundConversation = Boolean(
    activeThreadId ||
    activeClawChannel?.threadId.trim() ||
    activeClawChannel?.conversations.some((conversation) => conversation.localThreadId.trim()) ||
    activeClawChannel?.conversations.length ||
    activeClawChannel?.remoteSession?.chatId?.trim()
  )

  const canEditComposer = route === 'claw' ? clawHasInboundConversation : true
  const canCompose = runtimeReady && (
    route === 'claw'
      ? clawHasInboundConversation
      : (hasActiveThread || !!effectiveWorkspaceRoot)
  )
  const canChangeModel = canCompose && !busy
  const canSend = canCompose && !agentSelectionApplying && !attachmentUploadBusy && (
    input.trim().length > 0 ||
    (attachmentUploadEnabled && attachments.length > 0) ||
    (fileReferenceEnabled && fileReferences.length > 0) ||
    selectedCapabilities.length > 0
  )
  const canPickAttachment = canCompose && attachmentUploadEnabled && !attachmentUploadBusy
  const showIntentToolbar = !compact && route === 'chat'
  // Attachments must stay reachable outside the chat route (e.g. the Write
  // assistant panel), so any enabled attachment upload shows the "+" control
  // regardless of the compact variant.
  const showComposerMenuButton = showIntentToolbar || attachmentUploadEnabled || (route === 'engineering' && Boolean(onSelectCapability))
  const canTogglePlanMode = canCompose && Boolean(onPlanCommand)
  const canOpenGoalPanel = !compact && canCompose && route !== 'claw'
  const canCompactThread = !compact && Boolean(activeThreadId) && runtimeReady && !busy
  const canOpenSkillPicker = (showIntentToolbar || (route === 'engineering' && Boolean(onSelectCapability))) && canCompose && !agentSelectionApplying
  const isUnavailableSkill = (reference: CallableCapabilityReference): boolean =>
    reference.kind === 'skill' && !skillsLoading && !callableCapabilitiesError &&
    !skillCommands.some(skill => skill.id === reference.id)
  const showPluginPicker = showIntentToolbar && Boolean(onSelectCapability || onManagePlugins)
  const canOpenComposerMenu = showComposerMenuButton && (
    (canPickAttachment && Boolean(onPickAttachments)) || canTogglePlanMode || canOpenGoalPanel || canCompactThread || canOpenSkillPicker || showPluginPicker
  )
  const showToolbarStartControls = showComposerMenuButton
  const showChangeSummary = !compact && route === 'chat' && changedFiles.length > 0
  const effectiveChangedFileStats = changedFileStats ?? changedFiles.reduce(
    (stats, file) => ({
      added: stats.added + file.added,
      removed: stats.removed + file.removed
    }),
    { added: 0, removed: 0 }
  )
  const visibleChangedFiles = changedFiles.slice(0, 3)
  const hiddenChangedFileCount = Math.max(0, changedFiles.length - visibleChangedFiles.length)
  const stretchModelPicker =
    compact && modelPickerMode === 'combobox' && !showToolbarStartControls && !hideModelPicker
  const draft = useComposerDraft({
    input,
    canCompose: canEditComposer,
    minHeight: composerMinHeight,
    maxHeight: composerMaxHeight
  })
  const [composerMenu, setComposerMenu] = useState<ComposerMenu | null>(null)
  const [compactingThread, setCompactingThread] = useState(false)
  const [sessionAutoApprove, setSessionAutoApprove] = useState(false)
  const [sessionAutoApproveBusy, setSessionAutoApproveBusy] = useState(false)
  const [cuaPopoverOpen, setCuaPopoverOpen] = useState(false)
  const [cuaWizardOpen, setCuaWizardOpen] = useState(false)
  const { status: cuaDriverStatus, runtimeSynced: cuaRuntimeSynced, initialized: cuaStatusInitialized } = useCuaDriverStatus()

  const showCuaComposerButton = !compact && (route === 'chat' || route === 'engineering')
  useEffect(() => {
    if (!showCuaComposerButton) return
    if (!cuaStatusInitialized || (runtimeReady && !cuaRuntimeSynced)) {
      void cuaDriverStatusStore.refresh().catch(() => undefined)
    }
    try {
      if (window.localStorage.getItem(CUA_WIZARD_RESUME_STORAGE_KEY)) {
        setCuaWizardOpen(true)
      }
    } catch { /* ignore */ }
  }, [showCuaComposerButton, runtimeReady, cuaStatusInitialized, cuaRuntimeSynced])
  const SESSION_AUTO_APPROVE_PREF_KEY = 'railwise:session-auto-approve-pref'
  const readStickyAutoApprovePref = (): 'on' | 'off' | null => {
    try {
      const value = window.localStorage.getItem(SESSION_AUTO_APPROVE_PREF_KEY)
      return value === 'on' || value === 'off' ? value : null
    } catch {
      return null
    }
  }
  const writeStickyAutoApprovePref = (enabled: boolean): void => {
    try {
      window.localStorage.setItem(SESSION_AUTO_APPROVE_PREF_KEY, enabled ? 'on' : 'off')
    } catch { /* ignore */ }
  }
  const manualAutoApproveDisabledThreadsRef = useRef<Set<string>>(new Set())
  const executionApprovalPolicy = executionSettings?.approvalPolicy
  const executionSandboxMode = executionSettings?.sandboxMode
  const executionFullAccessPreset = Boolean(
    executionApprovalPolicy &&
    executionSandboxMode &&
    inferPermissionPreset(executionApprovalPolicy, executionSandboxMode) === 'full-access'
  )

  useEffect(() => {
    let active = true
    if (!runtimeReady || !activeThreadId || typeof window.workwise?.runtimeRequest !== 'function') {
      setSessionAutoApprove(false)
      return
    }
    const syncThreadSessionApproval = async (): Promise<void> => {
      try {
        const res = await window.workwise.runtimeRequest(
          `/v1/threads/${encodeURIComponent(activeThreadId)}/session-approvals`,
          'GET'
        )
        if (!active || !res.ok) return
        const parsed = JSON.parse(res.body) as { allowAll?: boolean }
        if (parsed.allowAll) {
          setSessionAutoApprove(true)
          return
        }
        const stickyPref = readStickyAutoApprovePref()
        const shouldAutoEnable =
          !manualAutoApproveDisabledThreadsRef.current.has(activeThreadId) &&
          (stickyPref === 'on' || (stickyPref === null && executionFullAccessPreset))
        if (shouldAutoEnable) {
          const postRes = await window.workwise.runtimeRequest(
            `/v1/threads/${encodeURIComponent(activeThreadId)}/session-approvals`,
            'POST',
            JSON.stringify({ allowAll: true })
          )
          if (!active) return
          if (postRes.ok) {
            const postParsed = (() => {
              try {
                return JSON.parse(postRes.body) as { allowAll?: boolean }
              } catch {
                return { allowAll: true }
              }
            })()
            setSessionAutoApprove(postParsed.allowAll !== false)
            return
          }
        }
        setSessionAutoApprove(false)
      } catch {
        /* ignore network hiccup */
      }
    }
    void syncThreadSessionApproval()
    const onChanged = (event: Event): void => {
      const detail = (event as CustomEvent<{ threadId?: string | null; allowAll?: boolean }>).detail
      if (detail?.threadId && detail.threadId === activeThreadId && typeof detail.allowAll === 'boolean') {
        if (detail.allowAll) {
          manualAutoApproveDisabledThreadsRef.current.delete(activeThreadId)
        } else {
          manualAutoApproveDisabledThreadsRef.current.add(activeThreadId)
        }
        setSessionAutoApprove(detail.allowAll)
      }
    }
    const onGlobalChanged = (event: Event): void => {
      const detail = (event as CustomEvent<{ allowAll?: boolean }>).detail
      if (typeof detail?.allowAll !== 'boolean') return
      const next = detail.allowAll
      if (next) {
        manualAutoApproveDisabledThreadsRef.current.delete(activeThreadId)
      } else {
        manualAutoApproveDisabledThreadsRef.current.add(activeThreadId)
      }
      void window.workwise.runtimeRequest(
        `/v1/threads/${encodeURIComponent(activeThreadId)}/session-approvals`,
        'POST',
        JSON.stringify({ allowAll: next })
      ).then((res) => {
        if (active && res.ok) setSessionAutoApprove(next)
      }).catch(() => undefined)
    }
    const onWindowFocus = (): void => {
      void syncThreadSessionApproval()
    }
    window.addEventListener('railwise:session-approval-changed', onChanged)
    window.addEventListener('railwise:global-auto-approve-changed', onGlobalChanged)
    window.addEventListener('focus', onWindowFocus)
    return () => {
      active = false
      window.removeEventListener('railwise:session-approval-changed', onChanged)
      window.removeEventListener('railwise:global-auto-approve-changed', onGlobalChanged)
      window.removeEventListener('focus', onWindowFocus)
    }
  }, [activeThreadId, runtimeReady, executionFullAccessPreset])
  const toggleSessionAutoApprove = async (): Promise<void> => {
    if (!runtimeReady || !activeThreadId || sessionAutoApproveBusy || typeof window.workwise?.runtimeRequest !== 'function') return
    const next = !sessionAutoApprove
    setSessionAutoApproveBusy(true)
    try {
      const res = await window.workwise.runtimeRequest(
        `/v1/threads/${encodeURIComponent(activeThreadId)}/session-approvals`,
        'POST',
        JSON.stringify({ allowAll: next })
      )
      if (res.ok) {
        const parsed = (() => {
          try {
            return JSON.parse(res.body) as { allowAll?: boolean; resolvedApprovalIds?: string[] }
          } catch {
            return {}
          }
        })()
        const resolvedAllowAll = typeof parsed.allowAll === 'boolean' ? parsed.allowAll : next
        if (resolvedAllowAll) {
          manualAutoApproveDisabledThreadsRef.current.delete(activeThreadId)
        } else {
          manualAutoApproveDisabledThreadsRef.current.add(activeThreadId)
        }
        writeStickyAutoApprovePref(resolvedAllowAll)
        setSessionAutoApprove(resolvedAllowAll)
        const resolvedIds = Array.isArray(parsed.resolvedApprovalIds) ? new Set(parsed.resolvedApprovalIds) : null
        if (next && resolvedIds && resolvedIds.size > 0) {
          useChatStore.setState((s) => ({
            blocks: s.blocks.map((b) =>
              b.kind === 'approval' && b.status === 'pending' && resolvedIds.has(b.approvalId)
                ? { ...b, status: 'allowed' as const }
                : b
            )
          }))
        }
        void refreshTaskState()
      }
    } catch {
      /* ignore network hiccup */
    } finally {
      setSessionAutoApproveBusy(false)
    }
  }
  const [menuSearch, setMenuSearch] = useState('')
  const [goalPanelOpen, setGoalPanelOpen] = useState(false)
  const [dismissedSlashInput, setDismissedSlashInput] = useState<string | null>(null)
  const slashQuery = composerMenu || goalPanelOpen || dismissedSlashInput === input ? null : getSlashQuery(input)
  const toolbarPicker = composerMenu === 'skills' || composerMenu === 'plugins' ? composerMenu : null
  const composerMenuOpen = composerMenu !== null
  const pickerQuery = toolbarPicker ? menuSearch.trim().normalize('NFKC').toLowerCase() : slashQuery
  const [composerCursor, setComposerCursor] = useState(() => input.length)
  const [selectedCommandIndex, setSelectedCommandIndex] = useState(0)
  const [selectedSkillMentionIndex, setSelectedSkillMentionIndex] = useState(0)
  const [dismissedSkillMentionKey, setDismissedSkillMentionKey] = useState<string | null>(null)
  const [fileMentionSuggestions, setFileMentionSuggestions] = useState<ComposerFileReference[]>([])
  const [fileMentionLoading, setFileMentionLoading] = useState(false)
  const [fileMentionError, setFileMentionError] = useState<string | null>(null)
  const [selectedFileMentionIndex, setSelectedFileMentionIndex] = useState(0)
  const [dismissedFileMentionKey, setDismissedFileMentionKey] = useState<string | null>(null)
  const [goalRuntimeNowMs, setGoalRuntimeNowMs] = useState(() => Date.now())
  const [reviewRepositoryRoot, setReviewRepositoryRoot] = useState('')
  const composerRootRef = useRef<HTMLDivElement | null>(null)
  const suggestionAnchorRef = useRef<HTMLDivElement | null>(null)
  const slashListId = useId()
  const composerActionsId = useId()
  const composerPickerId = useId()
  const slashListRef = useRef<HTMLDivElement | null>(null)
  const pickerSearchRef = useRef<HTMLInputElement | null>(null)
  const skillListRef = useRef<HTMLDivElement | null>(null)
  const fileListRef = useRef<HTMLDivElement | null>(null)
  const composerMenuButtonRef = useRef<HTMLButtonElement | null>(null)
  const skillsShortcutButtonRef = useRef<HTMLButtonElement | null>(null)
  const composerMenuPanelRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    setReviewRepositoryRoot('')
  }, [effectiveWorkspaceRoot])
  useEffect(() => {
    setComposerMenu(null)
    setGoalPanelOpen(false)
  }, [activeThreadId, effectiveWorkspaceRoot, route])
  const goalPanelRef = useRef<HTMLDivElement | null>(null)
  const goalRuntimeStartedAtRef = useRef<number | null>(null)
  const placeholder = !runtimeReady
    ? unavailableReason || t('runtimeActionNeedsConnection')
    : !hasActiveThread && !effectiveWorkspaceRoot
      ? t('workspaceRequiredToCreateThread')
      : goalPanelOpen && route !== 'claw'
        ? t('goalComposerPlaceholder')
      : replyingToQuestion
        ? t('userInputCustomPlaceholder')
      : busy
        ? t('composerQueuePlaceholder')
        : route === 'claw'
            ? clawHasInboundConversation
              ? t('clawPlaceholder', { name: clawAgentName })
              : t('clawPlaceholderNeedsInbound')
            : mode === 'plan'
              ? t('composerPlanPlaceholder')
              : hasActiveThread
                ? t('placeholder')
                : t('composerStartsThread')
  const footerHint = !runtimeReady
    ? unavailableReason || t('composerOfflineHint')
    : !hasActiveThread && !effectiveWorkspaceRoot
      ? t('composerWorkspaceHint')
      : route === 'claw'
          ? clawHasInboundConversation
            ? t('clawComposerHint')
            : ''
          : t('composerSlashHint')
  const slashCommands = useMemo<SlashCommand[]>(() => {
    const threadActionDisabled = !runtimeReady || busy || !activeThreadId
    const goalActionDisabled = !canOpenGoalPanel
    const commands: SlashCommand[] = []
    if (onPlanCommand) {
      commands.push({
        id: 'plan',
        title: t('slashCommandPlanTitle'),
        description: t('slashCommandPlanDescription'),
        keywords: ['plan', 'planner', 'planning', '规划', '计划'],
        icon: <ListTodo className="h-4 w-4" strokeWidth={1.9} />
      })
    }

    if (route !== 'claw') {
      const dynamicSkillCommands = skillCommands
        .filter((skill) => skill.id.trim() && skill.name.trim())
        .sort((left, right) => {
          if (route === 'engineering') return 0
          const leftProject = isProjectSkill(left, effectiveWorkspaceRoot)
          const rightProject = isProjectSkill(right, effectiveWorkspaceRoot)
          if (leftProject !== rightProject) return leftProject ? -1 : 1
          return left.name.localeCompare(right.name)
        })
        .map<SlashCommand>((skill) => {
          const scopeLabel = isProjectSkill(skill, effectiveWorkspaceRoot)
            ? t('slashSkillScopeProject')
            : t('slashSkillScopeGlobal')
          const triggers = [
            ...(skill.triggers?.commands ?? []),
            ...(skill.triggers?.fileTypes ?? []),
            ...(skill.triggers?.promptPatterns ?? [])
          ]
          return {
            id: `skill:${skill.id}`,
            kind: 'skill',
            title: skill.name,
            description: skill.description?.trim() || t('slashSkillDescriptionFallback'),
            keywords: [skill.id, skill.name, scopeLabel, 'skill', '技能', ...triggers],
            icon: <Sparkles className="h-4 w-4" strokeWidth={1.9} />,
            scopeLabel,
            disabled: !runtimeReady || !onSelectCapability
          }
        })
      commands.unshift(...dynamicSkillCommands)

      commands.push({
        id: 'goal',
        title: t('slashCommandGoalTitle'),
        description: t('slashCommandGoalDescription'),
        keywords: ['goal', 'objective', 'target', '目标', '任务'],
        icon: <Target className="h-4 w-4" strokeWidth={1.9} />,
        disabled: goalActionDisabled
      })

      if (onBtwCommand && !hideBtwCommand) {
        // `/btw` is available even while the main thread is busy — the
        // point of the command is to run a parallel aside next to a
        // running task.
        commands.push({
          id: 'btw',
          title: t('slashCommandBtwTitle'),
          description: t('slashCommandBtwDescription'),
          keywords: ['btw', 'by-the-way', 'aside', 'side', '顺便', '旁支'],
          icon: <MessageCircleMore className="h-4 w-4" strokeWidth={1.9} />,
          disabled: !runtimeReady || !activeThreadId
        })
      }

      if (onReviewCommand) {
        commands.push({
          id: 'review',
          title: t('slashCommandReviewTitle'),
          description: t('slashCommandReviewDescription'),
          keywords: REVIEW_COMMAND_ALIASES,
          icon: <SearchCode className="h-4 w-4" strokeWidth={1.9} />,
          disabled: threadActionDisabled
        })
      }

      commands.push(
        {
          id: 'compact',
          title: t('slashCommandCompactTitle'),
          description: t('slashCommandCompactDescription'),
          keywords: COMPACT_COMMAND_ALIASES,
          icon: <Minimize2 className="h-4 w-4" strokeWidth={1.9} />,
          disabled: threadActionDisabled
        },
        {
          id: 'fork',
          title: t('slashCommandForkTitle'),
          description: t('slashCommandForkDescription'),
          keywords: ['fork', 'branch', 'copy', '分叉', '复制'],
          icon: <GitFork className="h-4 w-4" strokeWidth={1.9} />,
          disabled: threadActionDisabled
        }
      )

      if (activeThreadArchived) {
        commands.push({
          id: 'restore',
          title: t('slashCommandRestoreTitle'),
          description: t('slashCommandRestoreDescription'),
          keywords: ['restore', 'unarchive', '恢复'],
          icon: <RotateCcw className="h-4 w-4" strokeWidth={1.9} />,
          disabled: threadActionDisabled
        })
      } else {
        commands.push({
          id: 'archive',
          title: t('slashCommandArchiveTitle'),
          description: t('slashCommandArchiveDescription'),
          keywords: ['archive', 'hide', '归档'],
          icon: <Archive className="h-4 w-4" strokeWidth={1.9} />,
          disabled: threadActionDisabled
        })
      }
    }

    return commands
  }, [
    activeThreadArchived,
    activeThreadId,
    busy,
    canOpenGoalPanel,
    effectiveWorkspaceRoot,
    hideBtwCommand,
    onBtwCommand,
    onPlanCommand,
    onReviewCommand,
    route,
    runtimeReady,
    skillCommands,
    onSelectCapability,
    t
  ])

  const capabilityCommands = useMemo<CapabilityCommand[]>(() => {
    if (callableCapabilitiesLoading || callableCapabilitiesError) return []
    const selected = new Set(selectedCapabilities.map(capabilityKey))
    return callableCapabilities.filter(capability => capability.kind !== 'skill').map((capability) => ({
      id: `capability:${capabilityKey(capability)}`,
      kind: 'capability',
      capability,
      title: capability.label,
      description: capability.description ?? '',
      keywords: [capability.id, t(capability.kind === 'connector' ? 'composerCapabilityConnector' : 'composerCapabilityPlugin')],
      icon: capability.kind === 'connector' ? <Plug className="h-4 w-4" /> : <Puzzle className="h-4 w-4" />,
      badge: selected.has(capabilityKey(capability)) ? t('composerCapabilitySelected') : t(capability.kind === 'connector' ? 'composerCapabilityConnector' : 'composerCapabilityPlugin'),
      disabled: !canCompose || agentSelectionApplying || !onSelectCapability || selected.has(capabilityKey(capability))
    }))
  }, [agentSelectionApplying, canCompose, callableCapabilities, callableCapabilitiesError, callableCapabilitiesLoading, onSelectCapability, selectedCapabilities, t])
  const filteredComposerCommands = useMemo<ComposerCommand[]>(() => {
    if (pickerQuery == null) return []
    const options = toolbarPicker === 'plugins'
      ? capabilityCommands
      : toolbarPicker === 'skills' ? slashCommands.filter(command => command.kind === 'skill') : slashCommands
    if (!pickerQuery) return options
    return options.filter((command) => {
      const haystack = [command.id, command.title, command.description, ...command.keywords]
      return haystack.some((part) => part.normalize('NFKC').toLowerCase().includes(pickerQuery))
    })
  }, [capabilityCommands, pickerQuery, slashCommands, toolbarPicker])

  const commandIndex = Math.min(selectedCommandIndex, filteredComposerCommands.length - 1)
  const enabledCommandIndex = filteredComposerCommands[commandIndex]?.disabled
    ? moveComposerOption(commandIndex, filteredComposerCommands, 1)
    : commandIndex
  const highlightedComposerCommand = filteredComposerCommands[enabledCommandIndex] ?? null
  const highlightedSlashCommand = slashQuery != null ? highlightedComposerCommand : null
  const pickerTitle = toolbarPicker === 'skills' ? t('composerMenuSkills')
    : toolbarPicker === 'plugins' ? t('composerMenuPlugins') : t('slashCommandMenuTitle')
  const pickerLoading = toolbarPicker === 'plugins' ? callableCapabilitiesLoading : skillsLoading && route !== 'claw'
  const pickerSearchLabel = toolbarPicker === 'plugins' ? t('composerMenuSearchPlugins') : t('composerMenuSearchSkills')
  const activeSkillMention = useMemo<SkillMentionContext | null>(() => {
    if (slashQuery != null || route === 'claw') return null
    return getSkillMentionAtCursor(input, composerCursor)
  }, [composerCursor, input, route, slashQuery])
  const skillMentionSuggestions = useMemo(() => {
    const query = activeSkillMention?.query.trim().toLowerCase() ?? ''
    if (!query) return []
    return skillCommands
      .filter((skill) => {
        const haystack = `${skill.id} ${skill.name} ${skill.description ?? ''}`.toLowerCase()
        return haystack.includes(query)
      })
      .sort((left, right) => left.name.localeCompare(right.name))
      .slice(0, 20)
  }, [activeSkillMention?.query, skillCommands])
  const activeSkillMentionKey = activeSkillMention
    ? `${activeSkillMention.start}:${activeSkillMention.query}`
    : null
  const showSkillMentionMenu =
    canCompose &&
    Boolean(activeSkillMention) &&
    skillMentionSuggestions.length > 0 &&
    activeSkillMentionKey !== dismissedSkillMentionKey &&
    !composerMenuOpen &&
    !goalPanelOpen
  const highlightedSkillMention =
    skillMentionSuggestions.length > 0
      ? skillMentionSuggestions[Math.min(selectedSkillMentionIndex, skillMentionSuggestions.length - 1)]
      : null
  const activeFileMention = useMemo<ComposerFileMention | null>(() => {
    if (!fileReferenceEnabled || slashQuery != null || showSkillMentionMenu || !effectiveWorkspaceRoot) return null
    return getFileMentionAtCursor(input, composerCursor)
  }, [composerCursor, effectiveWorkspaceRoot, fileReferenceEnabled, input, showSkillMentionMenu, slashQuery])
  const activeFileMentionKey = activeFileMention
    ? `${activeFileMention.start}:${activeFileMention.query}:${activeFileMention.quoted ? 'q' : 'p'}`
    : null
  const showFileMentionMenu =
    canCompose &&
    Boolean(activeFileMention) &&
    activeFileMentionKey !== dismissedFileMentionKey &&
    !composerMenuOpen &&
    !goalPanelOpen
  const suggestionMaxHeight = useComposerSuggestionBounds(
    pickerQuery != null || composerMenuOpen || goalPanelOpen || showSkillMentionMenu || showFileMentionMenu,
    suggestionAnchorRef
  )
  const highlightedFileMention =
    fileMentionSuggestions.length > 0
      ? fileMentionSuggestions[Math.min(selectedFileMentionIndex, fileMentionSuggestions.length - 1)]
      : null
  useLayoutEffect(() => {
    revealActiveSuggestion(pickerQuery != null ? slashListRef.current
      : showSkillMentionMenu ? skillListRef.current : showFileMentionMenu ? fileListRef.current : null)
  }, [pickerQuery, showSkillMentionMenu, showFileMentionMenu, highlightedComposerCommand?.id,
    highlightedSkillMention?.id, highlightedFileMention?.relativePath, suggestionMaxHeight])
  const parsedGoalCommand = parseGoalCommand(input)
  const goalPanelDraftObjective = getGoalPanelDraftObjective(input, goalPanelOpen)
  const canSetGoalPanelDraft =
    route !== 'claw'
    && runtimeReady
    && canOpenGoalPanel
    && goalPanelDraftObjective.length > 0
  const primaryActionLabel = highlightedSkillMention && showSkillMentionMenu
    ? t('slashCommandApply')
    : highlightedSlashCommand
      ? t('slashCommandApply')
      : canSetGoalPanelDraft
      ? t('goalSetCurrentInput')
    : replyingToQuestion
      ? t('userInputSubmit')
    : busy
      ? t('queueMessage')
      : t('send')
  const primaryActionDisabled = highlightedSkillMention && showSkillMentionMenu
    ? false
    : highlightedSlashCommand
      ? highlightedSlashCommand.disabled === true
    : canSetGoalPanelDraft
      ? false
    : !canSend
  const primaryActionLoading = !runtimeReady
  const goalRuntimeStartedAtMs = goalRuntimeStartedAtRef.current
  const liveGoalElapsedSeconds =
    busy && activeThreadGoal?.status === 'active' && goalRuntimeStartedAtMs != null
      ? Math.max(0, Math.floor((goalRuntimeNowMs - goalRuntimeStartedAtMs) / 1000))
      : 0
  const goalElapsedLabel = activeThreadGoal
    ? formatGoalElapsedSeconds((activeThreadGoal.timeUsedSeconds ?? 0) + liveGoalElapsedSeconds)
    : ''
  const goalBannerLabel = activeThreadGoal
    ? activeThreadGoal.status === 'active'
      ? t('goalActiveHeading')
      : t(`goalStatusShort.${activeThreadGoal.status}`)
    : ''
  useEffect(() => {
    setSelectedCommandIndex(0)
  }, [pickerQuery, toolbarPicker])

  useEffect(() => {
    setSelectedSkillMentionIndex(0)
  }, [activeSkillMentionKey])

  useEffect(() => {
    setSelectedFileMentionIndex(0)
  }, [activeFileMentionKey])

  useEffect(() => {
    if (!showFileMentionMenu || !activeFileMention || !effectiveWorkspaceRoot) {
      setFileMentionSuggestions((current) => (current.length === 0 ? current : []))
      setFileMentionLoading(false)
      setFileMentionError(null)
      return
    }

    let cancelled = false
    const timer = window.setTimeout(() => {
      setFileMentionLoading(true)
      setFileMentionError(null)
      void loadComposerWorkspaceReferenceSuggestions({
        threadId: activeThreadId,
        workspaceRoot: effectiveWorkspaceRoot,
        query: activeFileMention.query,
        allowLegacyFallback: import.meta.env.VITE_WORKWISE_LEGACY_INLINE_FILE_CONTEXT === '1',
        legacySearch: async () => {
          const index = await loadWorkspaceFileIndex(effectiveWorkspaceRoot)
          return filterWorkspaceFileMentionSuggestions(index.files, activeFileMention.query, fileReferences)
        }
      })
        .then((suggestions) => {
          if (cancelled) return
          setFileMentionSuggestions(
            filterWorkspaceFileMentionSuggestions(suggestions, activeFileMention.query, fileReferences)
          )
        })
        .catch((error) => {
          if (!cancelled) {
            setFileMentionSuggestions([])
            setFileMentionError(formatRuntimeError(error, t('composerFileMentionSearchFailed')))
          }
        })
        .finally(() => {
          if (!cancelled) setFileMentionLoading(false)
        })
    }, 80)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [activeFileMention, activeThreadId, effectiveWorkspaceRoot, fileReferences, showFileMentionMenu, t])

  useEffect(() => {
    if (!composerMenuOpen && !goalPanelOpen) return

    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (composerMenuButtonRef.current?.contains(target)) return
      if (skillsShortcutButtonRef.current?.contains(target)) return
      if (composerMenuPanelRef.current?.contains(target)) return
      if (goalPanelRef.current?.contains(target)) return
      setComposerMenu(null)
      setGoalPanelOpen(false)
    }

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      setComposerMenu(null)
      setGoalPanelOpen(false)
      if (composerMenuOpen) draft.focusComposer()
    }

    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [composerMenuOpen, goalPanelOpen, draft.focusComposer])

  useLayoutEffect(() => {
    if (toolbarPicker) pickerSearchRef.current?.focus({ preventScroll: true })
    if (composerMenu === 'actions') {
      composerMenuPanelRef.current?.querySelector<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)')?.focus({ preventScroll: true })
    }
  }, [composerMenu, toolbarPicker])

  useEffect(() => {
    const shouldTimeGoal = busy && activeThreadGoal?.status === 'active'
    if (!shouldTimeGoal) {
      goalRuntimeStartedAtRef.current = null
      setGoalRuntimeNowMs(Date.now())
      return
    }

    if (goalRuntimeStartedAtRef.current == null) {
      const startedAt = Date.now()
      goalRuntimeStartedAtRef.current = startedAt
      setGoalRuntimeNowMs(startedAt)
    }

    const interval = window.setInterval(() => {
      setGoalRuntimeNowMs(Date.now())
    }, 1000)
    return () => window.clearInterval(interval)
  }, [busy, activeThreadGoal?.createdAt, activeThreadGoal?.objective, activeThreadGoal?.status])

  const applySlashCommand = (commandId: SlashCommandId): void => {
    if (commandId.startsWith('skill:')) {
      const command = slashCommands.find((item) => item.id === commandId)
      if (command && !command.disabled) {
        onSelectCapability?.({ kind: 'skill', id: commandId.slice('skill:'.length), label: command.title })
        setInput('')
        draft.focusComposer()
      }
      return
    }
    if (commandId === 'plan') {
      setInput('')
      setMode('plan')
      onPlanCommand?.()
      draft.focusComposer()
      return
    }
    if (commandId === 'compact') {
      setInput('')
      void compactActiveThread()
      draft.focusComposer()
      return
    }
    if (commandId === 'goal') {
      setInput('')
      setGoalPanelOpen(true)
      draft.focusComposer()
      return
    }
    if (commandId === 'review' && onReviewCommand) {
      setInput('')
      void onReviewCommand({
        kind: 'uncommittedChanges',
        repositoryRoot: reviewRepositoryRoot || undefined
      })
      draft.focusComposer()
      return
    }
    if (commandId === 'fork') {
      setInput('')
      void forkActiveThread()
      draft.focusComposer()
      return
    }
    if (commandId === 'archive' && activeThreadId) {
      setInput('')
      void archiveThread(activeThreadId, true)
      draft.focusComposer()
      return
    }
    if (commandId === 'restore' && activeThreadId) {
      setInput('')
      void archiveThread(activeThreadId, false)
      draft.focusComposer()
      return
    }
    if (commandId === 'btw' && onBtwCommand) {
      // Empty aside — open a side conversation without a seed question.
      setInput('')
      void onBtwCommand()
      return
    }
  }

  const runGoalCommand = (command: ReturnType<typeof parseGoalCommand>): boolean => {
    if (command === false) return false
    if (!canOpenGoalPanel) return true
    setInput('')
    setGoalPanelOpen(false)
    if (command.action === 'menu') {
      setGoalPanelOpen(true)
      draft.focusComposer()
      return true
    }
    if (command.action === 'set') {
      void setActiveThreadGoal(command.objective)
      return true
    }
    if (command.action === 'pause') {
      void setActiveThreadGoalStatus('paused')
      return true
    }
    if (command.action === 'resume') {
      void setActiveThreadGoalStatus('active')
      return true
    }
    if (command.action === 'clear') {
      void clearActiveThreadGoal()
      return true
    }
    return true
  }

  const setGoalFromComposerInput = (): boolean => {
    if (!canSetGoalPanelDraft) return false
    setInput('')
    setGoalPanelOpen(false)
    void setActiveThreadGoal(goalPanelDraftObjective)
    draft.focusComposer()
    return true
  }

  const handleComposerMenuButtonClick = (): void => {
    if (!canOpenComposerMenu) return
    setGoalPanelOpen(false)
    if (slashQuery != null) setDismissedSlashInput(input)
    setComposerMenu(composerMenuOpen ? null : 'actions')
    if (composerMenuOpen) draft.focusComposer()
  }

  const handleAttachmentMenuClick = (): void => {
    if (!canPickAttachment || !onPickAttachments) return
    setComposerMenu(null)
    fileInputRef.current?.click()
    draft.focusComposer()
  }

  useImperativeHandle(actionsRef, () => ({ focus: draft.focusComposer, pickAttachments: handleAttachmentMenuClick }))

  const handlePlanToolbarClick = (): void => {
    if (!canTogglePlanMode) return
    setComposerMenu(null)
    if (mode === 'plan') {
      setMode('agent')
    } else {
      setMode('plan')
      onPlanCommand?.()
    }
    draft.focusComposer()
  }

  const handleGoalMenuClick = (): void => {
    if (!canOpenGoalPanel) return
    setComposerMenu(null)
    setGoalPanelOpen(true)
    draft.focusComposer()
  }

  const handleCompactContext = async (): Promise<void> => {
    if (!canCompactThread || compactingThread) return
    setComposerMenu(null)
    setCompactingThread(true)
    try {
      await compactActiveThread()
    } finally {
      setCompactingThread(false)
    }
    draft.focusComposer()
  }

  const openToolbarPicker = (picker: 'skills' | 'plugins'): void => {
    setMenuSearch('')
    setSelectedCommandIndex(0)
    setComposerMenu(picker)
    if (picker === 'plugins') onOpenCapabilities?.()
  }

  const handleComposerMenuKeys = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault()
      setComposerMenu(null)
      draft.focusComposer()
      return
    }
    if (event.key === 'Tab') {
      setComposerMenu(null)
      composerMenuButtonRef.current?.focus({ preventScroll: true })
      return
    }
    const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)')]
    const index = items.indexOf(document.activeElement as HTMLButtonElement)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : event.key === 'ArrowDown' ? (index + 1) % items.length
      : event.key === 'ArrowUp' ? (Math.max(index, 0) + items.length - 1) % items.length : -1
    const item = items[next]
    if (!item) return
    event.preventDefault()
    item.focus({ preventScroll: true })
    revealActiveSuggestion(event.currentTarget, item)
  }

  const syncComposerCursor = (element = draft.textareaRef.current): void => {
    if (!element) return
    setComposerCursor(element.selectionStart ?? input.length)
  }

  const applyComposerCommand = (command: ComposerCommand): void => {
    if (command.disabled) return
    if (!toolbarPicker && command.kind !== 'capability') {
      applySlashCommand(command.id)
      return
    }
    if (command.kind === 'capability') {
      onSelectCapability?.(command.capability)
      draft.focusComposer()
    } else if (command.kind === 'skill') {
      onSelectCapability?.({ kind: 'skill', id: command.id.slice('skill:'.length), label: command.title })
      draft.focusComposer()
    }
    setComposerMenu(null)
  }

  const applyFileMention = (reference: ComposerFileReference | null): void => {
    if (!reference || !activeFileMention) return
    const next = replaceFileMentionInInput(input, activeFileMention, reference)
    setInput(next.input)
    onAddFileReference?.(reference)
    setDismissedFileMentionKey(null)
    window.requestAnimationFrame(() => {
      const textarea = draft.textareaRef.current
      if (!textarea) return
      textarea.focus()
      textarea.setSelectionRange(next.cursor, next.cursor)
      setComposerCursor(next.cursor)
    })
  }

  const applySkillMention = (skill: SkillCommand | null): void => {
    if (!skill || !activeSkillMention || !onSelectCapability) return
    onSelectCapability({ kind: 'skill', id: skill.id, label: skill.name })
    const { start, end } = activeSkillMention
    setInput(input.slice(0, start) + input.slice(end))
    setDismissedSkillMentionKey(null)
    window.requestAnimationFrame(() => {
      const textarea = draft.textareaRef.current
      if (!textarea) return
      textarea.focus()
      textarea.setSelectionRange(start, start)
      setComposerCursor(start)
    })
  }

  const removeFileReference = (relativePath: string): void => {
    onRemoveFileReference?.(relativePath)
    const nextInput = removeComposerFileMentionToken(input, relativePath)
    if (nextInput !== input) {
      setInput(nextInput)
      window.requestAnimationFrame(() => syncComposerCursor())
    }
    draft.focusComposer()
  }

  const handlePrimaryAction = (): void => {
    if (highlightedSkillMention && showSkillMentionMenu) {
      applySkillMention(highlightedSkillMention)
      return
    }
    if (highlightedSlashCommand) {
      applyComposerCommand(highlightedSlashCommand)
      return
    }
    if (slashQuery === '') return
    if (setGoalFromComposerInput()) {
      return
    }
    if (runGoalCommand(parsedGoalCommand)) {
      return
    }
    const compactCommand = parseCompactCommand(input)
    if (compactCommand) {
      const command = slashCommands.find((item) => item.id === 'compact')
      if (command?.disabled) return
      setInput('')
      void compactActiveThread(compactCommand.reason)
      draft.focusComposer()
      return
    }
    if (onReviewCommand) {
      const reviewCommand = parseReviewCommand(input)
      if (reviewCommand !== false) {
        const command = slashCommands.find((item) => item.id === 'review')
        if (command?.disabled) return
        setInput('')
        void onReviewCommand({
          ...reviewCommand,
          repositoryRoot: reviewRepositoryRoot || reviewCommand.repositoryRoot
        })
        draft.focusComposer()
        return
      }
    }
    // Send-time interception: `/btw <question>` is treated as a side
    // conversation spawn, mirroring the plan-mode interception.
    if (onBtwCommand && !hideBtwCommand) {
      const parsed = parseBtwCommand(input)
      if (parsed !== false) {
        setInput('')
        void onBtwCommand(parsed ?? undefined)
        return
      }
    }
    onSend()
  }

  const handleCommandPickerKeys = (event: ReactKeyboardEvent<HTMLTextAreaElement | HTMLInputElement>): boolean => {
    if (event.key === 'Escape') {
      event.preventDefault()
      if (toolbarPicker) {
        setComposerMenu(null)
        draft.focusComposer()
      } else {
        setDismissedSlashInput(input)
      }
      return true
    }
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && filteredComposerCommands.length > 0) {
      event.preventDefault()
      setSelectedCommandIndex(moveComposerOption(enabledCommandIndex, filteredComposerCommands, event.key === 'ArrowDown' ? 1 : -1))
      return true
    }
    if (toolbarPicker && event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
      event.preventDefault()
      if (highlightedComposerCommand) applyComposerCommand(highlightedComposerCommand)
      return true
    }
    return false
  }

  const handleComposerKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    const composing = draft.isComposingEvent(event)
    if (!composing && draft.shouldSuppressKeyRepeat(event)) {
      event.preventDefault()
      return
    }
    const sendByEnter =
      event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey

    if (!composing && showSkillMentionMenu) {
      if (event.key === 'ArrowDown' && skillMentionSuggestions.length > 0) {
        event.preventDefault()
        setSelectedSkillMentionIndex((current) => (current + 1) % skillMentionSuggestions.length)
        return
      }
      if (event.key === 'ArrowUp' && skillMentionSuggestions.length > 0) {
        event.preventDefault()
        setSelectedSkillMentionIndex((current) =>
          current === 0 ? skillMentionSuggestions.length - 1 : current - 1
        )
        return
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && highlightedSkillMention) {
        event.preventDefault()
        applySkillMention(highlightedSkillMention)
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setDismissedSkillMentionKey(activeSkillMentionKey)
        return
      }
    }

    if (!composing && showFileMentionMenu) {
      if (event.key === 'ArrowDown' && fileMentionSuggestions.length > 0) {
        event.preventDefault()
        setSelectedFileMentionIndex((current) => (current + 1) % fileMentionSuggestions.length)
        return
      }
      if (event.key === 'ArrowUp' && fileMentionSuggestions.length > 0) {
        event.preventDefault()
        setSelectedFileMentionIndex((current) =>
          current === 0 ? fileMentionSuggestions.length - 1 : current - 1
        )
        return
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && highlightedFileMention) {
        event.preventDefault()
        applyFileMention(highlightedFileMention)
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setDismissedFileMentionKey(activeFileMentionKey)
        setFileMentionSuggestions([])
        return
      }
    }

    if (!composing && pickerQuery != null && handleCommandPickerKeys(event)) return

    if (!sendByEnter || composing) return

    event.preventDefault()
    handlePrimaryAction()
  }

  const handleComposerShellMouseDown = (event: ReactMouseEvent<HTMLDivElement>): void => {
    if (!canEditComposer) return
    const target = event.target
    if (
      target instanceof Element &&
      target.closest("button,input,textarea,select,a,summary,[role='button'],[contenteditable='true']")
    ) {
      return
    }
    event.preventDefault()
    draft.textareaRef.current?.focus()
  }

  useEffect(() => {
    if (compact || route !== 'chat' || !canEditComposer) return
    const active = document.activeElement
    const activeIsExternalEditor =
      active instanceof HTMLElement &&
      Boolean(active.closest("input,textarea,select,[contenteditable='true']")) &&
      !composerRootRef.current?.contains(active)
    if (activeIsExternalEditor) return

    const frame = window.requestAnimationFrame(() => {
      const current = document.activeElement
      const currentIsExternalEditor =
        current instanceof HTMLElement &&
        Boolean(current.closest("input,textarea,select,[contenteditable='true']")) &&
        !composerRootRef.current?.contains(current)
      if (!currentIsExternalEditor) {
        draft.textareaRef.current?.focus()
      }
    })

    return () => window.cancelAnimationFrame(frame)
  }, [activeThreadId, canEditComposer, compact, route, runtimeReady, draft.textareaRef])

  const handleAttachmentInput = (event: ChangeEvent<HTMLInputElement>): void => {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (files.length === 0 || !onPickAttachments) return
    onPickAttachments(files)
  }

  const handleComposerPaste = (event: ReactClipboardEvent<HTMLElement>): void => {
    handleComposerAttachmentPaste({
      canPickAttachment,
      clipboardData: event.clipboardData,
      preventDefault: () => event.preventDefault(),
      onPickAttachments,
      onPasteClipboardImage,
      isAdditionalAttachment
    })
  }

  const handleComposerDragOver = (event: ReactDragEvent<HTMLDivElement>): void => {
    const dataTransferTypes = Array.from(event.dataTransfer.types ?? [])
    if (!dataTransferTypes.includes('Files') && !event.dataTransfer.files?.length) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }

  const insertTextAtComposerCursor = (text: string): void => {
    if (!text) return
    const textarea = draft.textareaRef.current
    const currentValue = input
    const selectionStart = textarea?.selectionStart ?? composerCursor ?? currentValue.length
    const selectionEnd = textarea?.selectionEnd ?? selectionStart
    const before = currentValue.slice(0, selectionStart)
    const after = currentValue.slice(selectionEnd)
    const leadingPad = before.length > 0 && !/\s$/.test(before) ? ' ' : ''
    const trailingPad = after.length > 0 && !/^\s/.test(after) ? ' ' : ''
    const insertion = `${leadingPad}${text}${trailingPad}`
    const nextInput = `${before}${insertion}${after}`
    const nextCursor = before.length + insertion.length - trailingPad.length
    setInput(nextInput)
    window.requestAnimationFrame(() => {
      const el = draft.textareaRef.current
      if (!el) return
      el.focus()
      el.setSelectionRange(nextCursor, nextCursor)
      setComposerCursor(nextCursor)
    })
  }

  const handleComposerDrop = (event: ReactDragEvent<HTMLDivElement>): void => {
    const files = filesFromComposerTransfer(event.dataTransfer)
    if (!files.length) return
    event.preventDefault()
    const attachments = files.filter((file) => fileCanAttach(file, isAdditionalAttachment))
    if (canPickAttachment && attachments.length > 0) onPickAttachments?.(attachments)
    const pathFiles = files.filter((file) => !attachments.includes(file))
    if (pathFiles.length > 0) {
      const paths: string[] = []
      for (const file of pathFiles) {
        try {
          const path = window.workwise.getPathForFile(file)
          if (path) paths.push(path)
        } catch {
          // ignore files we cannot resolve a filesystem path for
        }
      }
      if (paths.length > 0) insertTextAtComposerCursor(paths.join(' '))
    }
    draft.focusComposer()
  }

  return (
    <div
      ref={composerRootRef}
      className={compact
        ? `ds-floating-composer ds-no-drag pointer-events-auto w-full pb-0 pt-0${forceToolbarRow ? ' ds-composer-toolbar-row' : ''}`
        : `ds-floating-composer ds-no-drag ds-chat-column-inset pointer-events-auto w-full max-w-4xl pb-3 pt-0${forceToolbarRow ? ' ds-composer-toolbar-row' : ''}`}
    >
      <CuaLiveControlBar
        threadId={activeThreadId ?? undefined}
        selectedModel={composerModel}
        cuaDriverStatus={cuaDriverStatus}
        onDriverStatusChanged={(next) => {
          cuaDriverStatusStore.applyStatus(next, true)
        }}
        onSwitchToVisionModel={onComposerModelChange ? () => { onComposerModelChange('deepseek-flash') } : undefined}
        onOpenSetupWizard={() => setCuaWizardOpen(true)}
      />
      <FloatingComposerQueuedMessages
        messages={queuedMessages}
        onRemove={onRemoveQueuedMessage}
      />
      <div ref={suggestionAnchorRef} className="relative">
        <CuaComposerPopover
          open={cuaPopoverOpen}
          status={cuaDriverStatus}
          onClose={() => setCuaPopoverOpen(false)}
          onStatusChanged={(next) => {
            cuaDriverStatusStore.applyStatus(next, true)
          }}
          onOpenPermissionGuide={() => setCuaWizardOpen(true)}
        />
        {!compact && activeThreadGoal && slashQuery == null && !goalPanelOpen && !composerMenuOpen ? (
          <div className="pointer-events-none absolute inset-x-3 bottom-full z-20 mb-2 flex justify-center">
            <div className="pointer-events-auto flex min-h-11 w-full max-w-[46rem] items-center gap-2 rounded-full border border-ds-border bg-ds-card/95 px-3 py-1.5 text-ds-muted shadow-[0_12px_34px_rgba(15,23,42,0.10)] backdrop-blur-xl dark:bg-ds-card/90">
              <Target className="h-3.5 w-3.5 shrink-0 text-ds-faint" strokeWidth={1.9} />
              <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[13px] leading-5">
                <span className="shrink-0 font-semibold text-ds-ink">
                  {goalBannerLabel}
                </span>
                <span className="min-w-0 truncate text-ds-muted">
                  {activeThreadGoal.objective}
                </span>
                <span className="shrink-0 text-ds-faint">
                  · {goalElapsedLabel}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setGoalPanelOpen(true)
                    draft.focusComposer()
                  }}
                  className="ds-no-drag flex h-7 w-7 items-center justify-center rounded-full text-ds-faint transition hover:bg-ds-hover hover:text-ds-ink"
                  aria-label={t('goalActionEdit')}
                  title={t('goalActionEdit')}
                >
                  <Pencil className="h-3.5 w-3.5" strokeWidth={1.9} />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void setActiveThreadGoalStatus(activeThreadGoal.status === 'active' ? 'paused' : 'active')
                  }}
                  className="ds-no-drag flex h-7 w-7 items-center justify-center rounded-full text-ds-faint transition hover:bg-ds-hover hover:text-ds-ink"
                  aria-label={activeThreadGoal.status === 'active' ? t('goalActionPause') : t('goalActionResume')}
                  title={activeThreadGoal.status === 'active' ? t('goalActionPause') : t('goalActionResume')}
                >
                  {activeThreadGoal.status === 'active' ? (
                    <PauseCircle className="h-3.5 w-3.5" strokeWidth={1.9} />
                  ) : (
                    <PlayCircle className="h-3.5 w-3.5" strokeWidth={1.9} />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void clearActiveThreadGoal()
                  }}
                  className="ds-no-drag flex h-7 w-7 items-center justify-center rounded-full text-ds-faint transition hover:bg-ds-hover hover:text-ds-ink"
                  aria-label={t('goalActionClear')}
                  title={t('goalActionClear')}
                >
                  <Trash2 className="h-3.5 w-3.5" strokeWidth={1.9} />
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {composerMenu === 'actions' ? (
          <div
            ref={composerMenuPanelRef}
            id={composerActionsId}
            role="menu"
            aria-label={t('composerMenuTitle')}
            onKeyDown={handleComposerMenuKeys}
            style={{ maxHeight: suggestionMaxHeight ?? undefined, backgroundColor: 'var(--ds-bg-canvas)' }}
            className="ds-card-strong absolute bottom-full left-1 z-40 mb-2 w-60 max-w-[calc(100%_-_0.5rem)] overflow-y-auto rounded-[16px] p-1.5 shadow-[0_18px_46px_rgba(15,23,42,0.14)]"
          >
            {attachmentUploadEnabled ? (
              <ComposerActionItem
                label={t('composerAddFileOrImage')}
                icon={attachmentUploadBusy ? Loader2 : ImagePlus}
                spinning={attachmentUploadBusy}
                disabled={!canPickAttachment || !onPickAttachments}
                onClick={handleAttachmentMenuClick}
              />
            ) : null}
            {showIntentToolbar || (route === 'engineering' && Boolean(onSelectCapability)) ? (
              <ComposerActionItem
                label={t('composerMenuSkills')}
                icon={Sparkles}
                disabled={!canOpenSkillPicker}
                opensPicker
                onClick={() => openToolbarPicker('skills')}
              />
            ) : null}
            {!compact || Boolean(onPlanCommand) ? (
              <ComposerActionItem
                label={t('composerMenuPlanMode')}
                icon={ListTodo}
                checked={mode === 'plan'}
                disabled={!canTogglePlanMode}
                onClick={handlePlanToolbarClick}
              />
            ) : null}
            {!compact ? (
              <ComposerActionItem
                label={t('composerMenuPursueGoal')}
                icon={Target}
                disabled={!canOpenGoalPanel}
                onClick={handleGoalMenuClick}
              />
            ) : null}
            {showPluginPicker ? (
              <ComposerActionItem
                label={t('composerMenuPlugins')}
                icon={Plug}
                opensPicker
                onClick={() => openToolbarPicker('plugins')}
              />
            ) : null}
            {!compact ? (
              <ComposerActionItem
                label={t('composerMenuCompactContext')}
                icon={compactingThread ? Loader2 : Minimize2}
                spinning={compactingThread}
                disabled={!canCompactThread || compactingThread}
                onClick={() => void handleCompactContext()}
              />
            ) : null}
          </div>
        ) : null}

        {pickerQuery != null ? (
          <div
            ref={toolbarPicker ? composerMenuPanelRef : undefined}
            id={toolbarPicker ? composerPickerId : undefined}
            role={toolbarPicker ? 'dialog' : undefined}
            aria-label={toolbarPicker ? pickerTitle : undefined}
            style={{ maxHeight: suggestionMaxHeight ?? undefined, backgroundColor: 'var(--ds-bg-canvas)' }}
            className="ds-card-strong absolute bottom-full left-1/2 z-30 mb-2 flex w-[calc(100%_-_1rem)] max-w-[760px] -translate-x-1/2 flex-col overflow-hidden rounded-[16px] p-1.5 shadow-[0_18px_46px_rgba(15,23,42,0.14)]"
          >
            <div className="flex h-7 shrink-0 items-center gap-1.5 px-2.5 text-[11.5px] font-semibold text-ds-muted">
              {toolbarPicker ? (
                <button type="button" aria-label={t('composerMenuBack')} onClick={() => setComposerMenu('actions')} className="-ml-1.5 flex h-6 w-6 items-center justify-center rounded-md hover:bg-ds-hover">
                  <ChevronLeft className="h-4 w-4" aria-hidden />
                </button>
              ) : null}
              {pickerTitle}
            </div>
            {toolbarPicker ? (
              <input
                ref={pickerSearchRef}
                role="combobox"
                aria-label={pickerSearchLabel}
                aria-autocomplete="list"
                aria-expanded={filteredComposerCommands.length > 0}
                aria-controls={filteredComposerCommands.length ? slashListId : undefined}
                aria-activedescendant={highlightedComposerCommand ? `${slashListId}-${enabledCommandIndex}` : undefined}
                placeholder={pickerSearchLabel}
                value={menuSearch}
                onChange={event => setMenuSearch(event.target.value)}
                onKeyDown={event => {
                  if (!event.nativeEvent.isComposing && event.keyCode !== 229) handleCommandPickerKeys(event)
                }}
                className="mx-1 mb-1 mt-0.5 min-h-8 min-w-0 shrink-0 rounded-lg border border-ds-border bg-ds-card px-2.5 text-[13px] text-ds-ink placeholder:text-ds-muted"
              />
            ) : null}
            {pickerLoading ? (
              <div role="status" className="px-2.5 py-1 text-[12px] text-ds-muted">
                {t(toolbarPicker === 'plugins' ? 'composerCapabilityLoading' : 'slashSkillsLoading')}
              </div>
            ) : null}
            {toolbarPicker === 'plugins' && callableCapabilitiesError && !pickerLoading ? (
              <div role="status" className="min-h-0 overflow-y-auto px-2.5 py-2 text-[12px] text-ds-muted">{callableCapabilitiesError}</div>
            ) : null}
            {filteredComposerCommands.length > 0 ? (
              <div id={slashListId} role="listbox" aria-label={pickerTitle} ref={slashListRef} className="flex min-h-0 max-h-[300px] flex-1 flex-col gap-0.5 overflow-y-auto pr-1">
                {filteredComposerCommands.map((command, index) => {
                  const active = highlightedComposerCommand?.id === command.id
                  return (
                    <button
                      key={command.id}
                      id={`${slashListId}-${index}`}
                      role="option"
                      aria-selected={active}
                      data-composer-active={active ? 'true' : undefined}
                      type="button"
                      tabIndex={toolbarPicker ? -1 : undefined}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => applyComposerCommand(command)}
                      disabled={command.disabled}
                      className={`flex min-h-[52px] w-full items-center gap-2.5 rounded-[12px] px-2.5 py-2 text-left transition disabled:cursor-not-allowed disabled:opacity-45 ${
                        active && !command.disabled
                          ? 'bg-ds-hover text-ds-ink shadow-[inset_0_0_0_1px_rgba(15,23,42,0.06)]'
                          : 'text-ds-muted hover:bg-ds-hover hover:text-ds-ink disabled:hover:bg-transparent disabled:hover:text-ds-muted'
                      }`}
                    >
                      <span
                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-[10px] ${
                          active && !command.disabled ? 'bg-white text-accent shadow-sm dark:bg-ds-card' : 'bg-ds-hover text-ds-muted'
                        }`}
                      >
                        {command.icon}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13.5px] font-semibold leading-5 text-inherit">
                          {command.title}
                        </span>
                        {command.description ? <span className="mt-0.5 block truncate text-[12px] leading-4 text-ds-faint">{command.description}</span> : null}
                      </span>
                      <span className="hidden min-w-[106px] shrink-0 flex-col items-end gap-1 sm:flex">
                        {command.scopeLabel ? (
                          <span className="text-[10.5px] font-semibold leading-none text-ds-muted">
                            {command.scopeLabel}
                          </span>
                        ) : null}
                        {command.kind !== 'skill' ? <span className="max-w-[150px] truncate rounded-full border border-ds-border-muted px-2 py-0.5 text-[10.5px] font-semibold leading-4 text-ds-faint">
                          {command.badge ?? `/${command.id}`}
                        </span> : null}
                      </span>
                    </button>
                  )
                })}
              </div>
            ) : !pickerLoading && !(toolbarPicker === 'plugins' && callableCapabilitiesError) ? (
              <div className="min-h-0 overflow-y-auto rounded-[12px] border border-dashed border-ds-border-muted px-3 py-3 text-[12px] text-ds-muted">
                {t(!toolbarPicker ? 'slashCommandEmpty'
                  : pickerQuery ? 'composerMenuNoMatches'
                  : toolbarPicker === 'plugins' ? 'composerCapabilityEmpty' : 'composerMenuNoSkills')}
              </div>
            ) : null}
            {toolbarPicker === 'plugins' && onManagePlugins ? (
              <button type="button" onClick={() => { setComposerMenu(null); onManagePlugins() }} className="mt-1 min-h-8 shrink-0 rounded-lg border-t border-ds-border px-2.5 py-1 text-left text-[12px] font-medium text-ds-muted hover:bg-ds-hover hover:text-ds-ink">
                {t('composerManagePlugins')}
              </button>
            ) : null}
          </div>
        ) : null}

        {showSkillMentionMenu ? (
          <div style={{ maxHeight: suggestionMaxHeight ?? undefined, backgroundColor: 'var(--ds-bg-canvas)' }} className="ds-card-strong absolute bottom-full left-1/2 z-30 mb-2 flex w-[calc(100%_-_1rem)] max-w-[680px] -translate-x-1/2 flex-col overflow-hidden rounded-[16px] p-1.5 shadow-[0_18px_46px_rgba(15,23,42,0.14)]">
            <div className="flex h-7 shrink-0 items-center gap-2 px-2.5 text-[11.5px] font-semibold text-ds-muted">
              <Sparkles className="h-3.5 w-3.5 text-ds-faint" strokeWidth={1.9} />
              <span>{t('composerSkillMentionMenuTitle')}</span>
            </div>
            <div ref={skillListRef} className="flex min-h-0 max-h-[280px] flex-1 flex-col gap-0.5 overflow-y-auto pr-1">
              {skillMentionSuggestions.map((skill) => {
                const active = highlightedSkillMention?.id === skill.id
                return (
                  <button
                    key={skill.id}
                    data-composer-active={active ? 'true' : undefined}
                    type="button"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => applySkillMention(skill)}
                    className={`flex min-h-[46px] w-full items-center gap-2.5 rounded-[12px] px-2.5 py-2 text-left transition ${
                      active
                        ? 'bg-ds-hover text-ds-ink shadow-[inset_0_0_0_1px_rgba(15,23,42,0.06)]'
                        : 'text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
                    }`}
                  >
                    <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-[10px] ${active ? 'bg-white text-accent shadow-sm dark:bg-ds-card' : 'bg-ds-hover text-ds-muted'}`}>
                      <Sparkles className="h-4 w-4" strokeWidth={1.8} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13.5px] font-semibold leading-5 text-inherit">{skill.name}</span>
                      <span className="mt-0.5 block truncate text-[12px] leading-4 text-ds-faint">{skill.description || t('slashSkillDescriptionFallback')}</span>
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
        ) : null}

        {showFileMentionMenu ? (
          <div style={{ maxHeight: suggestionMaxHeight ?? undefined, backgroundColor: 'var(--ds-bg-canvas)' }} className="ds-card-strong absolute bottom-full left-1/2 z-30 mb-2 flex w-[calc(100%_-_1rem)] max-w-[680px] -translate-x-1/2 flex-col overflow-hidden rounded-[16px] p-1.5 shadow-[0_18px_46px_rgba(15,23,42,0.14)]">
            <div className="flex h-7 shrink-0 items-center gap-2 px-2.5 text-[11.5px] font-semibold text-ds-muted">
              <FileText className="h-3.5 w-3.5 text-ds-faint" strokeWidth={1.9} />
              <span>{t('composerFileMentionMenuTitle')}</span>
              {fileMentionLoading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-ds-faint" strokeWidth={1.9} />
              ) : null}
            </div>
            {fileMentionSuggestions.length > 0 ? (
              <div ref={fileListRef} className="flex min-h-0 max-h-[280px] flex-1 flex-col gap-0.5 overflow-y-auto pr-1">
                {fileMentionSuggestions.map((reference) => {
                  const active = highlightedFileMention?.relativePath === reference.relativePath
                  return (
                    <button
                      key={reference.relativePath}
                      data-composer-active={active ? 'true' : undefined}
                      type="button"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => applyFileMention(reference)}
                      className={`flex min-h-[46px] w-full items-center gap-2.5 rounded-[12px] px-2.5 py-2 text-left transition ${
                        active
                          ? 'bg-ds-hover text-ds-ink shadow-[inset_0_0_0_1px_rgba(15,23,42,0.06)]'
                          : 'text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
                      }`}
                    >
                      <span
                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-[10px] ${
                          active ? 'bg-white text-accent shadow-sm dark:bg-ds-card' : 'bg-ds-hover text-ds-muted'
                        }`}
                      >
                        <FileText className="h-4 w-4" strokeWidth={1.8} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13.5px] font-semibold leading-5 text-inherit">
                          {reference.name}
                        </span>
                        <span className="mt-0.5 block truncate text-[12px] leading-4 text-ds-faint">
                          {reference.relativePath}
                        </span>
                      </span>
                      <span className="hidden max-w-[170px] shrink-0 truncate rounded-full border border-ds-border-muted px-2 py-0.5 text-[10.5px] font-semibold leading-4 text-ds-faint sm:block">
                        {formatComposerFileMentionToken(reference.relativePath)}
                      </span>
                    </button>
                  )
                })}
              </div>
            ) : (
              <div className="rounded-[12px] border border-dashed border-ds-border-muted px-3 py-3 text-[12px] text-ds-faint">
                {fileMentionError ?? (fileMentionLoading ? t('composerFileMentionLoading') : t('composerFileMentionEmpty'))}
              </div>
            )}
          </div>
        ) : null}

        {goalPanelOpen && slashQuery == null ? (
          <div
            ref={goalPanelRef}
            style={{ maxHeight: suggestionMaxHeight ?? undefined, backgroundColor: 'var(--ds-bg-canvas)' }}
            className="absolute inset-x-2 bottom-full z-30 mb-3 overflow-y-auto rounded-[16px] border border-ds-border p-3 shadow-[0_18px_52px_rgba(15,23,42,0.14)]"
          >
            <div className="flex items-start gap-3">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-ds-border-muted text-ds-muted">
                <Target className="h-4 w-4" strokeWidth={1.9} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-2">
                  <div className="truncate text-[14px] font-semibold text-ds-ink">
                    {activeThreadGoal ? activeThreadGoal.objective : t('goalNoActiveTitle')}
                  </div>
                  {activeThreadGoal ? (
                    <span className="shrink-0 rounded-lg border border-ds-border-muted bg-ds-card px-2 py-0.5 text-[11px] font-semibold text-ds-muted">
                      {t(`goalStatusShort.${activeThreadGoal.status}`)}
                    </span>
                  ) : null}
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {canSetGoalPanelDraft ? (
                    <button
                      type="button"
                      onClick={setGoalFromComposerInput}
                      className="rounded-full border border-ds-border bg-ds-card px-3 py-1.5 text-[12px] font-semibold text-ds-ink transition hover:bg-ds-hover"
                    >
                      {t('goalSetCurrentInput')}
                    </button>
                  ) : null}
                  {activeThreadGoal?.status === 'active' ? (
                    <button
                      type="button"
                      onClick={() => {
                        setGoalPanelOpen(false)
                        void setActiveThreadGoalStatus('paused')
                      }}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-ds-border bg-ds-card text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
                      aria-label={t('goalActionPause')}
                      title={t('goalActionPause')}
                    >
                      <PauseCircle className="h-4 w-4" strokeWidth={1.9} />
                    </button>
                  ) : activeThreadGoal ? (
                    <button
                      type="button"
                      onClick={() => {
                        setGoalPanelOpen(false)
                        void setActiveThreadGoalStatus('active')
                      }}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-ds-border bg-ds-card text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
                      aria-label={t('goalActionResume')}
                      title={t('goalActionResume')}
                    >
                      <PlayCircle className="h-4 w-4" strokeWidth={1.9} />
                    </button>
                  ) : null}
                  {activeThreadGoal ? (
                    <button
                      type="button"
                      onClick={() => {
                        setGoalPanelOpen(false)
                        void clearActiveThreadGoal()
                      }}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-ds-border bg-ds-card text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
                      aria-label={t('goalActionClear')}
                      title={t('goalActionClear')}
                    >
                      <Trash2 className="h-4 w-4" strokeWidth={1.9} />
                    </button>
                  ) : null}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setGoalPanelOpen(false)}
                className="rounded-lg p-1.5 text-ds-faint transition hover:bg-ds-hover hover:text-ds-ink"
                aria-label={t('close')}
                title={t('close')}
              >
                <X className="h-4 w-4" strokeWidth={2} />
              </button>
            </div>
          </div>
        ) : null}

        <div
          className={`ds-composer-shell ds-chat-composer ds-frosted ds-no-drag flex flex-col gap-1 px-3 pb-2 pt-2 transition ${
            draft.focused ? 'ds-chat-composer-focus' : ''
          } ${compact ? 'rounded-[24px] px-3 py-2 shadow-none' : ''}`}
          onMouseDown={handleComposerShellMouseDown}
          onPaste={handleComposerPaste}
          onDragOver={handleComposerDragOver}
          onDrop={handleComposerDrop}
        >
          {showChangeSummary ? (
            <div className="ds-no-drag mb-1 rounded-2xl border border-ds-border-muted bg-ds-card/78 px-3 py-2 shadow-sm">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-ds-hover text-ds-muted">
                  <FileEdit className="h-4 w-4" strokeWidth={1.8} />
                </span>
                <div className="min-w-0 flex-1 basis-44">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px] font-semibold text-ds-ink">
                    <span className="truncate">{t('composerChangedFilesTitle', { count: changedFiles.length })}</span>
                    <span className="font-mono text-[12px] text-ds-diff-added">
                      +{effectiveChangedFileStats.added}
                    </span>
                    <span className="font-mono text-[12px] text-ds-diff-removed">
                      -{effectiveChangedFileStats.removed}
                    </span>
                  </div>
                  <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ds-muted">
                    {visibleChangedFiles.map((file) => (
                      <span key={file.path} className="max-w-[220px] truncate" title={file.path}>
                        {file.path}
                      </span>
                    ))}
                    {hiddenChangedFileCount > 0 ? (
                      <span className="text-ds-faint">
                        {t('composerChangedFilesMore', { count: hiddenChangedFileCount })}
                      </span>
                    ) : null}
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  {onOpenChanges ? (
                    <button
                      type="button"
                      onClick={onOpenChanges}
                      className="shrink-0 whitespace-nowrap rounded-full border border-ds-border bg-ds-card px-3 py-1.5 text-[12px] font-semibold text-ds-ink transition hover:bg-ds-hover"
                    >
                      {t('composerOpenChanges')}
                    </button>
                  ) : null}
                  {onReviewChanges ? (
                    <button
                      type="button"
                      disabled={reviewChangesDisabled}
                      onClick={onReviewChanges}
                      className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-ds-border bg-ds-card px-3 py-1.5 text-[12px] font-semibold text-ds-ink transition hover:bg-ds-hover disabled:cursor-not-allowed disabled:opacity-55"
                    >
                      <SearchCode className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
                      {t('composerReviewChanges')}
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          ) : null}
          {attachments.length > 0 || attachmentUploadError ? (
            <FloatingComposerAttachments
              attachments={attachments}
              error={attachmentUploadError}
              onRemove={onRemoveAttachment}
              onRetry={onRetryAttachment}
            />
          ) : null}
          <textarea
            ref={draft.textareaRef}
            rows={1}
            className={`ds-no-drag block w-full min-w-0 resize-none break-words bg-transparent px-1 py-2.5 text-[15px] leading-[1.45] text-ds-ink placeholder:text-ds-faint focus:outline-none [overflow-wrap:anywhere] ${
              canEditComposer ? '' : 'opacity-80'
            } ${compact ? 'text-[14px] py-2' : 'min-h-[40px]'}`}
            placeholder={placeholder}
            value={input}
            disabled={!canEditComposer}
            aria-controls={slashQuery != null && filteredComposerCommands.length ? slashListId : undefined}
            aria-activedescendant={highlightedSlashCommand ? `${slashListId}-${enabledCommandIndex}` : undefined}
            onChange={(e) => {
              setInput(e.target.value)
              setDismissedSlashInput(null)
              setComposerCursor(e.target.selectionStart ?? e.target.value.length)
              setDismissedFileMentionKey(null)
            }}
            onSelect={(e) => syncComposerCursor(e.currentTarget)}
            onFocus={draft.onFocus}
            onBlur={draft.onBlur}
            onCompositionStart={draft.onCompositionStart}
            onCompositionEnd={draft.onCompositionEnd}
            onKeyDown={handleComposerKeyDown}
            onKeyUp={draft.onKeyUp}
          />
          {fileReferences.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2 px-1">
              {fileReferences.map((reference) => (
                <span
                  key={reference.relativePath}
                  className="ds-no-drag inline-flex h-7 max-w-full items-center gap-1.5 rounded-lg border border-ds-border-muted bg-ds-card/80 px-2 text-[12px] font-medium text-ds-muted"
                  title={reference.relativePath}
                >
                  <FileText className="h-3.5 w-3.5 shrink-0 text-ds-faint" strokeWidth={1.8} />
                  <span className="max-w-52 truncate">{reference.relativePath}</span>
                  {onRemoveFileReference ? (
                    <button
                      type="button"
                      onClick={() => removeFileReference(reference.relativePath)}
                      className="rounded-full p-0.5 text-ds-faint transition hover:bg-ds-hover hover:text-ds-ink"
                      aria-label={t('composerRemoveFileReference')}
                      title={t('composerRemoveFileReference')}
                    >
                      <X className="h-3 w-3" strokeWidth={2} />
                    </button>
                  ) : null}
                </span>
              ))}
            </div>
          ) : null}
          {selectedCapabilities.length > 0 ? (
            <div role="group" aria-label={t('composerCapabilityDraft')} className="flex max-w-full flex-wrap items-center gap-2 px-1">
              {selectedCapabilities.map(reference => {
                const unavailable = isUnavailableSkill(reference)
                return (
                <span key={capabilityKey(reference)} data-composer-skill={reference.kind === 'skill' ? '' : undefined} className="ds-no-drag inline-flex h-7 max-w-full items-center gap-1.5 rounded-lg border border-ds-border-muted bg-ds-card px-2 text-[12px] font-medium text-ds-muted" title={reference.label}>
                  {reference.kind === 'skill' ? <Sparkles className="h-3.5 w-3.5 shrink-0 text-ds-faint" aria-hidden /> : <Plug className="h-3.5 w-3.5 shrink-0 text-ds-faint" aria-hidden />}
                  <span className="min-w-0 max-w-48 truncate">{reference.label}</span>
                  {unavailable ? <span className="shrink-0 text-ds-faint">{t('composerSkillUnavailableLabel')}</span> : null}
                  {onRemoveCapability ? (
                    <button type="button" onClick={() => { onRemoveCapability(reference); draft.focusComposer() }} className="shrink-0 rounded-full p-0.5 text-ds-faint hover:bg-ds-hover hover:text-ds-ink" aria-label={t('composerCapabilityRemove', { name: reference.label })}>
                      <X className="h-3 w-3" strokeWidth={2} />
                    </button>
                  ) : null}
                </span>
                )
              })}
              {selectedCapabilities.some(isUnavailableSkill) ? (
                <p role="status" className="w-full min-w-0 break-words text-xs leading-5 text-ds-muted">{t('slashSkillUnavailable')}</p>
              ) : null}
            </div>
          ) : null}
          {attachmentUploadEnabled ? (
            <input
              ref={fileInputRef}
              type="file"
              accept={attachmentAccept}
              multiple
              className="hidden"
              onChange={handleAttachmentInput}
            />
          ) : null}
          <div
            className={`ds-composer-toolbar flex ${compact ? 'min-h-7' : 'min-h-8'} items-center gap-1.5 ${
              showToolbarStartControls ? 'justify-between' : 'justify-end'
            }`}
          >
            {showToolbarStartControls ? (
              <div className="ds-composer-toolbar-start flex min-w-0 flex-1 items-center gap-1 overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {showComposerMenuButton ? (
                  <>
                    <button
                      ref={composerMenuButtonRef}
                      type="button"
                      disabled={!canOpenComposerMenu}
                      onClick={handleComposerMenuButtonClick}
                      className={`ds-no-drag flex ${compact ? 'h-7 w-7' : 'h-8 w-8'} shrink-0 items-center justify-center rounded-lg text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-45 ${
                        composerMenuOpen ? 'bg-ds-hover text-ds-ink' : ''
                      }`}
                      aria-label={t('composerMenuTitle')}
                      aria-haspopup={toolbarPicker ? 'dialog' : 'menu'}
                      aria-expanded={composerMenuOpen}
                      aria-controls={composerMenuOpen ? toolbarPicker ? composerPickerId : composerActionsId : undefined}
                      title={t('composerMenuTitle')}
                    >
                      <Plus className="h-4 w-4" strokeWidth={1.8} />
                    </button>
                    {route === 'engineering' && Boolean(onSelectCapability) ? (
                      <button
                        ref={skillsShortcutButtonRef}
                        type="button"
                        data-testid="engineering-composer-skills-btn"
                        disabled={!canOpenSkillPicker}
                        onClick={() => {
                          if (composerMenu === 'skills') {
                            setComposerMenu(null)
                            draft.focusComposer()
                          } else {
                            openToolbarPicker('skills')
                          }
                        }}
                        aria-expanded={composerMenu === 'skills'}
                        title={t('composerMenuSkills')}
                        className={`ds-no-drag ds-composer-pill-btn inline-flex ${compact ? 'h-7 px-2 text-[11.5px]' : 'h-8 px-2.5 text-[12px]'} shrink-0 items-center gap-1 rounded-lg border font-medium whitespace-nowrap transition disabled:cursor-not-allowed disabled:opacity-45 ${
                          composerMenu === 'skills'
                            ? 'border-accent/40 bg-accent/10 text-accent'
                            : 'border-ds-border-muted bg-ds-card text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
                        }`}
                      >
                        <Sparkles className={compact ? 'h-3 w-3 shrink-0 text-accent' : 'h-3.5 w-3.5 shrink-0 text-accent'} strokeWidth={1.85} />
                        <span className="ds-composer-skills-label">/{t('composerMenuSkills')}</span>
                      </button>
                    ) : null}
                    {showCuaComposerButton ? (() => {
                      const cuaReady = Boolean(
                        cuaDriverStatus?.enabled &&
                        cuaDriverStatus.state === 'ready'
                      )
                      const cuaNeedsPerm = cuaDriverStatus?.state === 'needs_permissions'
                      return (
                        <button
                          type="button"
                          data-testid="composer-cua-setup-btn"
                          aria-expanded={cuaPopoverOpen}
                          aria-haspopup="dialog"
                          onClick={() => {
                            setComposerMenu(null)
                            setCuaPopoverOpen((prev) => !prev)
                          }}
                          title={cuaReady ? t('cuaComposerReadyTitle') : t('cuaComposerSetupTitle')}
                          className={`ds-no-drag ds-composer-pill-btn inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium whitespace-nowrap transition ${
                            cuaPopoverOpen
                              ? 'border-accent/50 bg-accent/12 text-accent'
                              : cuaReady
                                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/15 dark:border-emerald-400/30 dark:text-emerald-300'
                                : cuaNeedsPerm
                                  ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 hover:bg-amber-500/15 dark:text-amber-300'
                                  : 'border-ds-border-muted bg-ds-card text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
                          }`}
                        >
                          <Monitor className="h-3.5 w-3.5 shrink-0" strokeWidth={1.85} />
                          <span className="hidden sm:inline">{t('cuaComposerLabel')}</span>
                          <span
                            aria-hidden="true"
                            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                              cuaReady ? 'bg-emerald-500' : cuaNeedsPerm ? 'bg-amber-500' : 'bg-ds-faint'
                            }`}
                          />
                        </button>
                      )
                    })() : null}
                    {mode === 'plan' ? (
                      <span
                        className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-ds-hover font-medium text-ds-muted ${
                          compact ? 'h-7 px-2 text-[11.5px]' : 'h-8 px-2.5 text-[12px]'
                        }`}
                        title={t('slashCommandPlanTitle')}
                      >
                        <ListTodo className="h-3.5 w-3.5 shrink-0" strokeWidth={1.9} />
                        <span>{t('slashCommandPlanTitle')}</span>
                      </span>
                    ) : null}
                    {activeThreadGoal?.status === 'active' ? (
                      <span
                        className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-ds-hover font-medium text-ds-muted ${
                          compact ? 'h-7 px-2 text-[11.5px]' : 'h-8 px-2.5 text-[12px]'
                        }`}
                        title={t('slashCommandGoalTitle')}
                      >
                        <Target className="h-3.5 w-3.5 shrink-0" strokeWidth={1.9} />
                        <span>{t('slashCommandGoalTitle')}</span>
                      </span>
                    ) : null}
                  </>
                ) : null}
              </div>
            ) : null}
            <div
              className={`ds-composer-selectors flex min-w-0 max-w-full flex-nowrap items-center justify-end gap-1.5 ${
                stretchModelPicker ? 'flex-1' : 'flex-[0_1_auto]'
              }`}
            >
              <div className="ds-composer-selector-group flex min-w-0 flex-1 items-center justify-end gap-1">
                {(route === 'chat' ? !compact && Boolean(activeThreadId) : route === 'engineering') ? (
                  <button
                    type="button"
                    data-testid="composer-session-auto-approve"
                    disabled={!runtimeReady || !activeThreadId || sessionAutoApproveBusy}
                    onClick={() => void toggleSessionAutoApprove()}
                    aria-pressed={sessionAutoApprove}
                    title={t(sessionAutoApprove ? 'approvalSessionAutoTitleOn' : 'approvalSessionAutoTitleOff')}
                    className={`ds-no-drag ds-composer-pill-btn inline-flex ${compact ? 'h-7 px-2 text-[11.5px]' : 'h-8 px-2.5 text-[12px]'} shrink-0 items-center gap-1 rounded-lg border font-medium whitespace-nowrap transition disabled:cursor-not-allowed disabled:opacity-45 ${
                      sessionAutoApprove
                        ? 'border-emerald-500/40 bg-emerald-500/12 text-emerald-700 hover:bg-emerald-500/18 dark:border-emerald-400/35 dark:text-emerald-300'
                        : 'border-ds-border-muted bg-ds-card text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
                    }`}
                  >
                    <ShieldCheck className={compact ? 'h-3 w-3 shrink-0' : 'h-3.5 w-3.5 shrink-0'} strokeWidth={1.9} />
                    <span>{t(sessionAutoApprove ? 'approvalSessionAutoOn' : 'approvalSessionAutoOff')}</span>
                  </button>
                ) : null}
                {onAgentChange && agentProfiles.length > 0 ? (
                  <FloatingComposerAgentPicker
                    compact={compact}
                    profiles={agentProfiles}
                    value={activeAgentId ?? ''}
                    applying={agentSelectionApplying}
                    disabled={busy || !runtimeReady}
                    onChange={onAgentChange}
                  />
                ) : null}
                {hideModelPicker ? null : (
                  <FloatingComposerModelPicker
                    compact={compact}
                    mode={modelPickerMode}
                    composerModel={composerModel}
                    composerProviderId={composerProviderId}
                    composerPickList={composerPickList}
                    composerModelGroups={composerModelGroups}
                    composerReasoningEffort={composerReasoningEffort}
                    canChangeModel={canChangeModel}
                    stretch={stretchModelPicker}
                    onComposerModelChange={onComposerModelChange}
                    onComposerReasoningEffortChange={onComposerReasoningEffortChange}
                  />
                )}
              </div>
              <div className="ds-composer-send-group flex shrink-0 items-center gap-1">
                {busy ? (
                  <button
                    type="button"
                    onClick={() => onInterrupt()}
                    className={`ds-no-drag flex ${compact ? 'h-8 w-8' : 'h-9 w-9'} shrink-0 items-center justify-center rounded-full bg-zinc-950 text-white shadow-[0_8px_18px_rgba(15,23,42,0.18)] transition hover:bg-zinc-800 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-200`}
                    aria-label={t('interrupt')}
                    title={t('interrupt')}
                  >
                    <Square className={compact ? 'h-3 w-3 fill-current' : 'h-3.5 w-3.5 fill-current'} strokeWidth={2.4} />
                  </button>
                ) : null}
                {!busy || canSend ? (
                  <button
                    type="button"
                    disabled={primaryActionDisabled}
                    onClick={handlePrimaryAction}
                    className={`ds-no-drag flex ${compact ? 'h-8 w-8' : 'h-9 w-9'} shrink-0 items-center justify-center rounded-full bg-zinc-950 text-white shadow-[0_8px_18px_rgba(15,23,42,0.18)] transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:bg-ds-card disabled:text-ds-faint disabled:shadow-none dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-200 dark:disabled:bg-ds-card dark:disabled:text-ds-faint`}
                    aria-label={primaryActionLabel}
                    title={primaryActionLabel}
                  >
                    {primaryActionLoading ? (
                      <Loader2 className={compact ? 'h-3.5 w-3.5 animate-spin' : 'h-4 w-4 animate-spin'} strokeWidth={2.2} />
                    ) : (
                      <Send className={compact ? 'h-3.5 w-3.5' : 'h-4 w-4'} strokeWidth={2.2} />
                    )}
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      </div>
      {compact ? null : (
        <div className="ds-composer-footer mt-1 flex min-h-7 flex-wrap items-center justify-between gap-x-2.5 gap-y-1.5 px-3">
          <div className="ds-composer-footer-left flex min-w-0 flex-1 flex-wrap items-center gap-2">
            {route !== 'claw' ? (
              <GitBranchPicker
                workspaceRoot={effectiveWorkspaceRoot}
                onRepositoryRootChange={setReviewRepositoryRoot}
              />
            ) : null}
            {showThreadUsageFooter ? (() => {
              const hasCacheSavings = Boolean(
                threadUsage &&
                ((threadUsage.cacheSavingsCny ?? 0) > 0 || threadUsage.cacheSavingsUsd > 0)
              )
              const contextOccupancyPercent =
                threadUsage?.lastPromptTokens != null &&
                threadUsage?.contextWindowTokens != null &&
                threadUsage.contextWindowTokens > 0
                  ? Math.min(100, Math.round((threadUsage.lastPromptTokens / threadUsage.contextWindowTokens) * 100))
                  : null
              const totalUsageTokens = threadUsage?.totalTokens ?? usageTokenDisplay?.tokens ?? 0
              const showQuickCompactButton = Boolean(activeThreadId) && !busy && totalUsageTokens > 0
              const effectiveSavedUsd = threadUsage
                ? threadUsage.cacheSavingsUsd + threadUsage.tokenEconomySavingsUsd
                : 0
              const effectiveSavedCny = threadUsage
                ? (threadUsage.cacheSavingsCny != null || threadUsage.tokenEconomySavingsCny != null
                    ? (threadUsage.cacheSavingsCny ?? 0) + (threadUsage.tokenEconomySavingsCny ?? 0)
                    : null)
                : null
              return (
              <div className="inline-flex max-w-full min-w-0 flex-wrap items-center gap-1.5">
              <div
                className="ds-composer-usage ds-no-drag inline-flex min-h-7 max-w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 overflow-visible rounded-md border border-ds-border-muted bg-ds-card px-2 py-0.5 text-[12px] font-medium leading-5 text-ds-muted"
                title={
                  threadUsage
                    ? t('sessionUsageDetailsTitle', {
                        tokens: formatCompactNumber(usageTokenDisplay?.tokens ?? threadUsage.totalTokens),
                        cost: formatCost(threadUsage.costUsd, i18n.language, threadUsage.costCny, threadUsage.costKnown),
                        saved: formatCost(
                          effectiveSavedUsd,
                          i18n.language,
                          effectiveSavedCny,
                          hasCacheSavings || threadUsage.tokenEconomySavingsTokens > 0 || threadUsage.costKnown
                        ),
                        cache: formatPercent(threadUsage.cacheHitRate),
                        cached: formatCompactNumber(threadUsage.cachedTokens),
                        miss: formatCompactNumber(threadUsage.cacheMissTokens),
                        turns: threadUsage.turns
                      })
                    : usageTokenDisplay
                      ? t(
                          usageTokenDisplay.estimated ? 'sessionUsageEstimated' : 'sessionUsageTokens',
                          { tokens: formatCompactNumber(usageTokenDisplay.tokens) }
                        )
                      : t('sessionUsageUnavailable')
                }
              >
                <BarChart3 className="h-3.5 w-3.5 shrink-0 text-ds-faint" strokeWidth={1.9} />
                {threadUsage || liveUsage ? (
                  <>
                    <span className="ds-composer-usage-tokens shrink-0 truncate whitespace-nowrap tabular-nums">
                      {t(
                        usageTokenDisplay?.estimated ? 'sessionUsageEstimated' : 'sessionUsageTokens',
                        { tokens: formatCompactNumber(usageTokenDisplay?.tokens ?? 0) }
                      )}
                    </span>
                    {liveUsage?.tokensPerSecond != null ? (
                      <>
                        <span className="ds-composer-usage-tps-separator text-ds-faint">·</span>
                        <span className="ds-composer-usage-tps shrink-0 truncate whitespace-nowrap tabular-nums">
                          {t('sessionUsageTps', { tps: liveUsage.tokensPerSecond.toFixed(1) })}
                        </span>
                      </>
                    ) : null}
                    {threadUsage ? <>
                    <span className="ds-composer-usage-cost-separator text-ds-faint">·</span>
                    <span className="ds-composer-usage-cost shrink-0 truncate whitespace-nowrap tabular-nums">
                      {t('sessionUsageCost', {
                        cost: formatCost(threadUsage.costUsd, i18n.language, threadUsage.costCny, threadUsage.costKnown)
                      })}
                    </span>
                    {hasCacheSavings ? (
                      <>
                        <span className="ds-composer-usage-cache-savings-separator text-ds-faint">·</span>
                        <span
                          className="ds-composer-usage-cache-savings shrink-0 whitespace-nowrap tabular-nums text-emerald-700 dark:text-emerald-300"
                          title={t('sessionUsageCacheTitle', {
                            cached: formatCompactNumber(threadUsage.cachedTokens),
                            miss: formatCompactNumber(threadUsage.cacheMissTokens)
                          })}
                        >
                          {t('sessionUsageCacheSavings', {
                            cost: formatCost(
                              threadUsage.cacheSavingsUsd,
                              i18n.language,
                              threadUsage.cacheSavingsCny
                            )
                          })}
                        </span>
                      </>
                    ) : null}
                    {threadUsage.tokenEconomySavingsTokens > 0 ? (
                      <>
                        <span className="ds-composer-usage-context-savings-separator text-ds-faint">·</span>
                        <span
                          className="ds-composer-usage-context-savings shrink-0 whitespace-nowrap tabular-nums text-emerald-700 dark:text-emerald-300"
                          title={t('sessionUsageContextSavingsTitle', {
                            tokens: formatCompactNumber(threadUsage.tokenEconomySavingsTokens)
                          })}
                        >
                          {t('sessionUsageContextSavings', {
                            cost: formatCost(
                              threadUsage.tokenEconomySavingsUsd,
                              i18n.language,
                              threadUsage.tokenEconomySavingsCny
                            )
                          })}
                        </span>
                      </>
                    ) : null}
                    <span className="ds-composer-usage-cache-separator text-ds-faint">·</span>
                    <span className="ds-composer-usage-cache shrink-0 truncate whitespace-nowrap tabular-nums">
                      {t('sessionUsageCache', {
                        cache: formatPercent(threadUsage.cacheHitRate)
                      })}
                    </span>
                    {contextOccupancyPercent != null ? (
                      <>
                        <span className="ds-composer-usage-context-separator text-ds-faint">·</span>
                        <span
                          className={`ds-composer-usage-context shrink-0 whitespace-nowrap tabular-nums ${
                            contextOccupancyPercent >= 70
                              ? 'font-semibold text-amber-700 dark:text-amber-300'
                              : 'text-ds-muted'
                          }`}
                          title={t('sessionUsageContextTitle', {
                            used: formatCompactNumber(threadUsage.lastPromptTokens!),
                            window: formatCompactNumber(threadUsage.contextWindowTokens!)
                          })}
                        >
                          {t('sessionUsageContextOccupancy', { percent: contextOccupancyPercent })}
                        </span>
                      </>
                    ) : null}
                    <span className="ds-composer-usage-turns-separator text-ds-faint">·</span>
                    <span className="ds-composer-usage-turns shrink-0 truncate whitespace-nowrap tabular-nums">
                      {t('sessionUsageTurns', { turns: threadUsage.turns })}
                    </span>
                    </> : null}
                  </>
                ) : (
                  <span className="shrink-0 whitespace-nowrap text-ds-faint">
                    {threadUsageState.loading
                      ? t('sessionUsageLoading')
                      : t('sessionUsageUnavailable')}
                  </span>
                )}
              </div>
              {showQuickCompactButton ? (
                <button
                  type="button"
                  disabled={compactingThread}
                  onClick={() => void handleCompactContext()}
                  aria-label={t('composerMenuCompactContext')}
                  title={t('composerMenuCompactContextHint')}
                  className={`ds-composer-compact-btn ds-no-drag inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-2 text-[11.5px] font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${
                    contextOccupancyPercent != null && contextOccupancyPercent >= 70
                      ? 'border-amber-500/35 bg-amber-500/10 text-amber-800 hover:bg-amber-500/18 dark:text-amber-200'
                      : 'border-ds-border-muted bg-ds-card text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
                  }`}
                >
                  {compactingThread ? (
                    <Loader2 className="h-3 w-3 animate-spin" strokeWidth={2} />
                  ) : (
                    <Minimize2 className="h-3 w-3" strokeWidth={2} />
                  )}
                  <span>{t('composerCompactShort')}</span>
                </button>
              ) : null}
              </div>
              )
            })() : null}
          </div>
          {footerHint ? (
            <div className="ds-composer-footer-hint min-w-0 flex-1 text-right text-[12px] font-medium text-ds-faint">
              <span className="block truncate">{footerHint}</span>
            </div>
          ) : null}
        </div>
      )}
      <CuaSetupWizardModal
        open={cuaWizardOpen}
        initialStatus={cuaDriverStatus}
        onClose={() => setCuaWizardOpen(false)}
        onReadyChanged={(next) => cuaDriverStatusStore.applyStatus(next, true)}
      />
    </div>
  )
}
