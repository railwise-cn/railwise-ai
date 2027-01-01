import type { TaskRunV1 } from '@shared/agent-workbench'
import type { WorkspaceFileTarget } from '@shared/workspace-file'
import type { ChatBlock } from '../agent/types'
import {
  canonicalFileTargetKey,
  canonicalWorkspaceRelativePath,
  normalizeWorkspaceSlash
} from './workspace-file-key'

const PRIMARY_DELIVERABLE_EXTENSIONS = new Set([
  'pptx',
  'docx',
  'xlsx',
  'csv',
  'rwsheet',
  'pdf',
  'html',
  'htm',
  'mp4',
  'webm',
  'mov',
  'mp3',
  'wav'
])

const SECONDARY_DELIVERABLE_EXTENSIONS = new Set([
  'md',
  'markdown',
  'txt',
  'png',
  'jpg',
  'jpeg',
  'webp',
  'svg'
])

const AUTO_OPEN_EXTENSIONS = new Set([
  'pptx',
  'docx',
  'xlsx',
  'csv',
  'rwsheet',
  'pdf'
])

const PROCESS_PATH_SEGMENTS =
  /(?:^|\/)(?:notes|validation|sources|images|references|workflows|templates|\.agents|\.claude|\.codex|\.cursor|\.workwise|\.kun|\.git|node_modules|__pycache__)\//i

const PROCESS_FILENAMES =
  /(?:^|\/)(?:skill\.md|agents\.md|claude\.md|readme\.md|design_spec\.md|spec_lock\.md|outline\.md|storyboard\.md|shot_list\.md|audio_plan\.md|voiceover_script\.md|scene_plan\.md|remotion_spec\.md|report-workflow\.md|[a-z0-9_-]+-workflow\.md|project\.json|svg_quality_report\.json|svg_quality_first_page_report\.json)$/i

const READ_ONLY_TOOL_SUMMARY_PREFIX =
  /^(?:read_file|read|view_file|cat|head|tail|grep|rg|glob|find|list_dir|ls|activate_skill|load_skill|survey_read_context|survey_read_evidence|standard_query|norm_cite|kb_search|kb_read_public_doc|kb_read_local_page|kb_resolve_authority|kb_verify_citations|kb_list_offline_standards|读取|检索|查询|搜索|查看|加载)/i

const SLIDE_DECK_SVG_PATTERN = /^(?:(.+?)\/)?(svg_final|svg_output)\/[^/]+\.svg$/i
const SLIDE_DECK_TARGET_PATTERN = /^(?:(.+?)\/)?(svg_final|svg_output)$/i

function normalizeSlash(value: string): string {
  return normalizeWorkspaceSlash(value)
}

function fileExtension(filePath: string): string {
  const normalized = normalizeSlash(filePath)
  const fileName = normalized.split('/').pop() ?? ''
  const dot = fileName.lastIndexOf('.')
  return dot > 0 ? fileName.slice(dot + 1).toLowerCase() : ''
}

export function isPptProcessArtifactPath(filePath: string): boolean {
  const normalized = normalizeSlash(filePath)
  if (!normalized) return false
  if (PROCESS_PATH_SEGMENTS.test(normalized)) return true
  if (PROCESS_FILENAMES.test(normalized)) return true
  return SLIDE_DECK_SVG_PATTERN.test(normalized)
}

export function isSlideDeckTargetPath(filePath: string): boolean {
  return SLIDE_DECK_TARGET_PATTERN.test(normalizeSlash(filePath))
}

export function slideDeckProjectDir(filePath: string): string {
  const match = SLIDE_DECK_TARGET_PATTERN.exec(normalizeSlash(filePath))
  return match?.[1] ?? ''
}

export function slideDeckDisplayName(filePath: string, zh: boolean): string {
  const project = slideDeckProjectDir(filePath).split('/').filter(Boolean).pop()
  if (project) {
    return zh ? `${project} · 幻灯片预览` : `${project} · Slide Preview`
  }
  return zh ? '幻灯片实时预览' : 'Live Slide Preview'
}

function slideDeckTargetFromSvgPath(filePath: string): { projectDir: string; deckPath: string; stage: 'svg_output' | 'svg_final' } | null {
  const match = SLIDE_DECK_SVG_PATTERN.exec(normalizeSlash(filePath))
  if (!match) return null
  const projectDir = match[1] ?? ''
  const stage = match[2]!.toLowerCase() === 'svg_final' ? 'svg_final' : 'svg_output'
  const deckPath = projectDir ? `${projectDir}/${stage}` : stage
  return { projectDir, deckPath, stage }
}

function parentDirectory(filePath: string): string {
  const normalized = normalizeSlash(filePath)
  const slash = normalized.lastIndexOf('/')
  return slash > 0 ? normalized.slice(0, slash) : ''
}

function isPreviewableDeliverable(filePath: string): boolean {
  const normalized = normalizeSlash(filePath)
  if (!normalized) return false
  if (PROCESS_PATH_SEGMENTS.test(normalized) || PROCESS_FILENAMES.test(normalized)) return false
  if (SLIDE_DECK_SVG_PATTERN.test(normalized)) return false
  const ext = fileExtension(normalized)
  return PRIMARY_DELIVERABLE_EXTENSIONS.has(ext) || SECONDARY_DELIVERABLE_EXTENSIONS.has(ext)
}

function isAutoOpenDeliverable(filePath: string, hasDevPreview: boolean): boolean {
  if (isSlideDeckTargetPath(filePath)) return true
  const ext = fileExtension(filePath)
  if (AUTO_OPEN_EXTENSIONS.has(ext)) return true
  if (!hasDevPreview && (ext === 'html' || ext === 'htm')) return true
  return false
}

function deliverablePriorityTier(filePath: string): number {
  if (isSlideDeckTargetPath(filePath)) return 0
  const ext = fileExtension(filePath)
  if (PRIMARY_DELIVERABLE_EXTENSIONS.has(ext)) return 0
  return 1
}

function belongsToConversation(task: TaskRunV1, threadId: string | null): boolean {
  if (!threadId) return false
  return task.threadId === threadId || (task.originThreadId ?? task.threadId) === threadId
}

export type SessionDeliverableEntry = {
  key: string
  versionKey: string
  target: WorkspaceFileTarget
}

export type SessionDeliverablesResult = {
  deliverables: WorkspaceFileTarget[]
  deliverableEntries: SessionDeliverableEntry[]
  latestAutoOpen: { key: string; target: WorkspaceFileTarget } | null
}

type CandidateEntry = {
  dedupeKey: string
  autoOpenKey: string
  target: WorkspaceFileTarget
  autoOpen: boolean
  tier: number
  slideDeckProjectKey?: string
}

export function extractSessionDeliverables({
  blocks,
  tasks,
  threadId,
  workspaceRoot,
  hasDevPreview = false
}: {
  blocks: ChatBlock[]
  tasks: TaskRunV1[]
  threadId: string | null
  workspaceRoot: string
  hasDevPreview?: boolean
}): SessionDeliverablesResult {
  const normalizedDefaultRoot = normalizeSlash(workspaceRoot)
  const ordered: CandidateEntry[] = []
  const pptxProjectKeys = new Set<string>()
  const finalDeckProjects = new Set<string>()

  const pushCandidate = (
    rawPath: string | undefined,
    rawRoot: string | undefined,
    versionToken: string
  ): void => {
    const resolvedRoot = normalizeSlash(rawRoot ?? '') || normalizedDefaultRoot
    const cleanedPath = canonicalWorkspaceRelativePath(rawPath ?? '', resolvedRoot)
    if (!cleanedPath) return

    const deck = slideDeckTargetFromSvgPath(cleanedPath)
    if (deck) {
      const projectKey = `${resolvedRoot.toLowerCase()}::${deck.projectDir.toLowerCase()}`
      if (deck.stage === 'svg_final') finalDeckProjects.add(projectKey)
      ordered.push({
        dedupeKey: `deck::${projectKey}`,
        autoOpenKey: `deck::${projectKey}::${deck.stage}`,
        target: {
          path: deck.deckPath,
          ...(resolvedRoot ? { workspaceRoot: resolvedRoot } : {})
        },
        autoOpen: true,
        tier: 0,
        slideDeckProjectKey: projectKey
      })
      return
    }

    if (!isPreviewableDeliverable(cleanedPath)) return

    if (fileExtension(cleanedPath) === 'pptx') {
      const dir = parentDirectory(cleanedPath).toLowerCase()
      pptxProjectKeys.add(`${resolvedRoot.toLowerCase()}::${dir}`)
      // Also cover PPTX exported directly to workspace root when slides live in a subfolder
      pptxProjectKeys.add(`${resolvedRoot.toLowerCase()}::*`)
    }

    const target: WorkspaceFileTarget = {
      path: cleanedPath,
      ...(resolvedRoot ? { workspaceRoot: resolvedRoot } : {})
    }
    const dedupeKey = canonicalFileTargetKey(target, resolvedRoot).toLowerCase()
    ordered.push({
      dedupeKey,
      autoOpenKey: `${dedupeKey}::${versionToken}`,
      target,
      autoOpen: isAutoOpenDeliverable(cleanedPath, hasDevPreview),
      tier: deliverablePriorityTier(cleanedPath)
    })
  }

  for (const block of blocks) {
    if (block.kind !== 'tool') continue
    const generated = Array.isArray(block.meta?.generatedFiles) ? block.meta.generatedFiles : []
    for (let index = 0; index < generated.length; index += 1) {
      const file = generated[index]
      if (!file || typeof file !== 'object') continue
      const candidatePath =
        (typeof file.relativePath === 'string' && file.relativePath.trim()) ||
        (typeof file.path === 'string' && file.path.trim()) ||
        (typeof file.absolutePath === 'string' && file.absolutePath.trim()) ||
        ''
      pushCandidate(candidatePath, workspaceRoot, `block:${block.id}:gen:${index}`)
    }
    const metaToolName = typeof block.meta?.toolName === 'string' ? block.meta.toolName.trim() : ''
    if (
      block.status === 'success' &&
      block.filePath &&
      !READ_ONLY_TOOL_SUMMARY_PREFIX.test(block.summary.trim()) &&
      !(metaToolName && READ_ONLY_TOOL_SUMMARY_PREFIX.test(metaToolName))
    ) {
      pushCandidate(block.filePath, workspaceRoot, `block:${block.id}:file`)
    }
  }

  const conversationTasks = tasks
    .filter((task) => belongsToConversation(task, threadId))
    .slice()
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))

  for (const task of conversationTasks) {
    for (const artifact of task.artifacts) {
      if (artifact.validation !== 'valid') continue
      const root = artifact.authorizedRoot || task.workspaceRoot || workspaceRoot
      pushCandidate(
        artifact.relativePath,
        root,
        `task:${task.id}:${artifact.id}:${artifact.sha256 ?? task.updatedAt}`
      )
    }
  }

  const dedupedNewestFirst: CandidateEntry[] = []
  const seen = new Set<string>()
  for (let index = ordered.length - 1; index >= 0; index -= 1) {
    const entry = ordered[index]!
    if (entry.slideDeckProjectKey) {
      const rootPrefix = entry.slideDeckProjectKey.split('::')[0] ?? ''
      if (pptxProjectKeys.has(entry.slideDeckProjectKey) || pptxProjectKeys.has(`${rootPrefix}::*`)) {
        continue
      }
      if (
        finalDeckProjects.has(entry.slideDeckProjectKey) &&
        entry.target.path.toLowerCase().endsWith('/svg_output')
      ) {
        continue
      }
    }
    if (seen.has(entry.dedupeKey)) continue
    seen.add(entry.dedupeKey)
    dedupedNewestFirst.push(entry)
  }

  const prioritized = [
    ...dedupedNewestFirst.filter((entry) => entry.tier === 0),
    ...dedupedNewestFirst.filter((entry) => entry.tier > 0)
  ]

  const latestAutoEntry = prioritized.find((entry) => entry.autoOpen) ?? null
  return {
    deliverables: prioritized.map((entry) => entry.target),
    deliverableEntries: prioritized.map((entry) => ({
      key: canonicalFileTargetKey(entry.target, normalizedDefaultRoot),
      versionKey: entry.autoOpenKey,
      target: entry.target
    })),
    latestAutoOpen: latestAutoEntry
      ? { key: latestAutoEntry.autoOpenKey, target: latestAutoEntry.target }
      : null
  }
}
