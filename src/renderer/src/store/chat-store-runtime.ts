import type {
  AttachmentEvidenceEventPayload,
  ChatBlock,
  CompactionBlock,
  NormalizedThread,
  ReviewBlock,
  ReviewEventPayload,
  RuntimeStatusEventPayload,
  ThreadEventSink,
  ToolBlock,
  ToolEventPayload,
  UserInputQuestion
} from '../agent/types'
import { getProvider } from '../agent/registry'
import { rendererRuntimeClient } from '../agent/runtime-client'
import i18n from '../i18n'
import { describeRuntimeError, formatRuntimeError, getRuntimeErrorCode } from '../lib/format-runtime-error'
import { isClawWorkspacePath, isInternalTemporaryWorkspace, normalizeWorkspaceRoot } from '../lib/workspace-path'
import type { ClawImChannelV1 } from '@shared/app-settings'
import type { ChatState } from './chat-store-types'
import { isClawThread } from './chat-store-helpers'
import {
  collectAssistantTextForTurn,
  expirePendingApprovals,
  hasPendingHumanControl,
  reconcileOptimisticUserBlock,
  settlePendingRuntimeWorkAfterInterrupt,
  threadSnapshotLooksRunning,
  upsertUserBlock
} from './chat-store-runtime-helpers'
import {
  isWriteThreadId,
  WRITE_ASSISTANT_THREAD_TITLE
} from '../write/write-thread-registry'
import { isSddAssistantThread } from '../sdd/sdd-thread-registry'
import { isDesignAssistantThread } from '../design/design-thread-registry'
import { isKnowledgeAssistantThread } from '../knowledge/knowledge-thread-registry'
import { useWriteWorkspaceStore } from '../write/write-workspace-store'
import {
  armBusyWatchdog as armBusyWatchdogImpl,
  clearBusyWatchdog,
  resetBusyRecoveryAttempts,
  syncTurnCompletionPoll as syncTurnCompletionPollImpl
} from './chat-store-schedulers'
import {
  shouldProjectTerminalNotification,
  terminalNotificationDedupeKey,
  terminalReasonForTurnSnapshot,
  type TerminalNotificationReason
} from './terminal-notification-projection'
import {
  applyExactLiveUsage,
  applyLiveUsageCharacters,
  applyLiveUsageDelta,
  emptyLiveUsageProjection
} from './live-usage-projection'

const BUSY_WATCHDOG_MS = 180_000
const MAX_ACTIVE_TURN_TICK_GAP_MS = 30_000
const MAX_BUSY_RECOVERY_ATTEMPTS = 3
const MAX_RUNTIME_EVENT_TIMER_AGE_MS = 30 * 60_000
const CLOCK_SKEW_TOLERANCE_MS = 5_000
const RUNTIME_STREAM_RECOVERING_KEY = 'common:runtimeStreamRecovering'
const LEGACY_RUNTIME_STREAM_RECOVERING_VALUE = 'runtimeStreamRecovering'
const COMPLETION_NOTIFICATION_DEDUPE_LIMIT = 200
export const MAX_WATCHED_COMPLETION_NOTIFICATIONS = 200
export const MAX_PENDING_CLAW_FEISHU_MIRRORS = 50
const completionNotificationKeys: string[] = []
const completionNotificationKeySet = new Set<string>()
const watchCompletionNotificationKeys = new Map<string, string>()

export type PendingClawFeishuMirror = {
  threadId: string
  userBlockId: string
  userText: string
}

const pendingClawFeishuMirrors = new Map<string, PendingClawFeishuMirror>()
const turnActiveClocks = new Map<string, { lastHeartbeatAt: number; elapsedMs: number }>()

function touchActiveTurnClock(userId: string | null | undefined, now = Date.now()): void {
  if (!userId) return
  const existing = turnActiveClocks.get(userId)
  if (!existing) {
    turnActiveClocks.set(userId, { lastHeartbeatAt: now, elapsedMs: 0 })
    return
  }
  const delta = Math.max(0, now - existing.lastHeartbeatAt)
  existing.elapsedMs += Math.min(delta, MAX_ACTIVE_TURN_TICK_GAP_MS)
  existing.lastHeartbeatAt = now
}

function projectAttachmentEvidence(
  block: ChatBlock,
  event: AttachmentEvidenceEventPayload
): ChatBlock {
  if (block.kind !== 'user') return block
  const meta = block.meta
  const attachmentIds = Array.isArray(meta?.attachmentIds)
    ? meta.attachmentIds.filter((id): id is string => typeof id === 'string')
    : []
  const current = Array.isArray(meta?.attachments) ? meta.attachments : []
  const hasAttachment = current.some((attachment) => attachment.id === event.attachmentId) ||
    attachmentIds.includes(event.attachmentId)
  if (!hasAttachment) return block

  const nextAttachments = [...current]
  const index = nextAttachments.findIndex((attachment) => attachment.id === event.attachmentId)
  const currentAttachment = index >= 0 ? nextAttachments[index] : { id: event.attachmentId }
  if (event.status === 'ready') {
    const { degradationReasons: _degradationReasons, ...withoutFailure } = currentAttachment
    const next = { ...withoutFailure, state: 'ready' as const }
    if (index >= 0) nextAttachments[index] = next
    else nextAttachments.push(next)
  } else {
    const next = {
      ...currentAttachment,
      state: 'degraded' as const,
      ...(event.message ? { degradationReasons: [event.message] } : {})
    }
    if (index >= 0) nextAttachments[index] = next
    else nextAttachments.push(next)
  }
  return {
    ...block,
    meta: {
      ...meta,
      attachments: nextAttachments
    }
  }
}

export function watchTurnCompletionNotification(threadId: string, now = Date.now()): void {
  const normalizedThreadId = threadId.trim()
  if (!normalizedThreadId) return
  watchCompletionNotificationKeys.delete(normalizedThreadId)
  watchCompletionNotificationKeys.set(normalizedThreadId, `watch:${normalizedThreadId}:${now}`)
  while (watchCompletionNotificationKeys.size > MAX_WATCHED_COMPLETION_NOTIFICATIONS) {
    const oldestThreadId = watchCompletionNotificationKeys.keys().next().value
    if (!oldestThreadId) break
    watchCompletionNotificationKeys.delete(oldestThreadId)
  }
}

export function completionNotificationDedupeKeyForWatchedThread(
  threadId: string | null | undefined,
  now = Date.now()
): string {
  const normalizedThreadId = threadId?.trim()
  if (!normalizedThreadId) return `watch:unknown:${now}`
  return watchCompletionNotificationKeys.get(normalizedThreadId) ?? `watch:${normalizedThreadId}:${now}`
}

export function clearWatchedCompletionNotifications(): void {
  watchCompletionNotificationKeys.clear()
}

export function rememberPendingClawFeishuMirror(
  turnId: string,
  mirror: PendingClawFeishuMirror
): void {
  const normalizedTurnId = turnId.trim()
  const normalizedMirror = {
    threadId: mirror.threadId.trim(),
    userBlockId: mirror.userBlockId.trim(),
    userText: mirror.userText.trim()
  }
  if (
    !normalizedTurnId ||
    !normalizedMirror.threadId ||
    !normalizedMirror.userBlockId ||
    !normalizedMirror.userText
  ) {
    return
  }
  pendingClawFeishuMirrors.delete(normalizedTurnId)
  pendingClawFeishuMirrors.set(normalizedTurnId, normalizedMirror)
  while (pendingClawFeishuMirrors.size > MAX_PENDING_CLAW_FEISHU_MIRRORS) {
    const oldestTurnId = pendingClawFeishuMirrors.keys().next().value
    if (!oldestTurnId) break
    pendingClawFeishuMirrors.delete(oldestTurnId)
  }
}

export function takePendingClawFeishuMirror(
  turnId: string | null | undefined
): PendingClawFeishuMirror | undefined {
  const normalizedTurnId = turnId?.trim()
  if (!normalizedTurnId) return undefined
  const mirror = pendingClawFeishuMirrors.get(normalizedTurnId)
  pendingClawFeishuMirrors.delete(normalizedTurnId)
  return mirror
}

export function clearPendingClawFeishuMirrors(): void {
  pendingClawFeishuMirrors.clear()
}

export function buildFollowupMessageFromUserInput(
  questions: UserInputQuestion[],
  answers: Array<{ id: string; label: string; value?: string }>
): string {
  const isZh = i18n.language.toLowerCase().startsWith('zh')
  const title = isZh
    ? '上一个回合请求了 request_user_input，但当前运行时无法通过 HTTP 直接提交该工具结果。请把下面的用户回答当作 request_user_input 的结果继续执行：'
    : 'The previous turn requested request_user_input, but this runtime cannot submit that tool result over HTTP. Please treat the answers below as the request_user_input result and continue:'
  const unansweredLabel = isZh ? '（未回答）' : '(not answered)'
  const answerPrefix = isZh ? '回答: ' : 'Answer: '
  const noAnswerLabel = isZh ? '用户未提供问题回答。' : 'User did not provide answers.'
  if (questions.length === 0 || answers.length === 0) {
    return noAnswerLabel
  }
  const answerById = new Map<string, string>(answers.map((answer) => [answer.id, answer.value || answer.label]))
  const lines = [title]
  for (const question of questions) {
    const answerValue = answerById.get(question.id)
    const responseLine = answerValue ? `${answerPrefix}${answerValue}` : unansweredLabel
    lines.push(`${question.header}: ${question.question}`, responseLine)
  }
  return lines.join('\n')
}

function isUserInputInterruptError(message: string | undefined): boolean {
  const lowered = message?.toLowerCase() ?? ''
  return lowered.includes('cancel') && lowered.includes('awaiting user input')
}

function isInterruptSettledError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '')
  const code = getRuntimeErrorCode(error)
  if (code === 'aborted') return true
  if (isUserInputInterruptError(message)) return true
  const lowered = message.toLowerCase()
  return lowered.includes('interrupted') ||
    lowered.includes('aborted') ||
    lowered.includes('cancelled') ||
    lowered.includes('canceled')
}

export async function readActiveWriteWorkspace(fallbackWorkspaceRoot: string): Promise<string> {
  try {
    const settings = await rendererRuntimeClient.getSettings()
    return normalizeWorkspaceRoot(
      settings.write.activeWorkspaceRoot ||
      settings.write.defaultWorkspaceRoot ||
      settings.write.workspaces[0] ||
      fallbackWorkspaceRoot
    )
  } catch {
    return normalizeWorkspaceRoot(fallbackWorkspaceRoot)
  }
}

export async function readWriteWorkspaceRoots(): Promise<string[]> {
  try {
    const settings = await rendererRuntimeClient.getSettings()
    const roots = [
      settings.write.defaultWorkspaceRoot,
      settings.write.activeWorkspaceRoot,
      ...settings.write.workspaces
    ]
      .map((workspaceRoot) => normalizeWorkspaceRoot(workspaceRoot))
      .filter(Boolean)
    return [...new Set(roots)]
  } catch {
    return []
  }
}

export function runtimeErrorDetail(error: unknown): string {
  return describeRuntimeError(error).detail ?? ''
}

export function runtimeStreamRecoveringMessage(): string {
  return i18n.t(RUNTIME_STREAM_RECOVERING_KEY)
}

function isRuntimeStreamRecoveringError(error: string | null | undefined): boolean {
  return (
    error === runtimeStreamRecoveringMessage() ||
    error === LEGACY_RUNTIME_STREAM_RECOVERING_VALUE ||
    error === RUNTIME_STREAM_RECOVERING_KEY
  )
}

function clearRuntimeStreamRecoveringError(error: string | null): string | null {
  return isRuntimeStreamRecoveringError(error) ? null : error
}

function runtimeEventStartedAt(createdAt: string | undefined, now = Date.now()): number {
  if (!createdAt) return now
  const parsed = Date.parse(createdAt)
  if (!Number.isFinite(parsed)) return now
  if (parsed > now + CLOCK_SKEW_TOLERANCE_MS) return now
  if (now - parsed > MAX_RUNTIME_EVENT_TIMER_AGE_MS) return now
  return parsed
}

export function forkedMessageCount(blocks: ChatBlock[]): number {
  return blocks.filter((block) => block.kind === 'user' || block.kind === 'assistant').length
}

export function forkedTurnCount(blocks: ChatBlock[]): number {
  return blocks.filter((block) => block.kind === 'user').length
}

function rememberCompletionNotificationKey(key: string): boolean {
  if (!key) return true
  if (completionNotificationKeySet.has(key)) return false
  completionNotificationKeySet.add(key)
  completionNotificationKeys.push(key)
  while (completionNotificationKeys.length > COMPLETION_NOTIFICATION_DEDUPE_LIMIT) {
    const stale = completionNotificationKeys.shift()
    if (stale) completionNotificationKeySet.delete(stale)
  }
  return true
}

export function clearWatchedCompletionNotification(threadId: string): void {
  const normalizedThreadId = threadId.trim()
  if (!normalizedThreadId) return
  watchCompletionNotificationKeys.delete(normalizedThreadId)
}

function notifyTerminal(
  threadId: string | null,
  state: ChatState,
  reason: TerminalNotificationReason,
  turnId?: string | null,
  approvalId?: string | null,
  dedupeKey?: string
): void {
  if (!threadId || typeof window === 'undefined' || typeof window.workwise?.showTurnCompleteNotification !== 'function') return
  const watched = Boolean(state.watchTurnCompletion?.[threadId])
  const input = { reason, threadId, turnId, approvalId }
  if (!shouldProjectTerminalNotification(input, {
    activeThreadId: state.activeThreadId,
    currentTurnId: state.currentTurnId,
    watched
  })) return
  const key = dedupeKey || terminalNotificationDedupeKey(input)
  if (!rememberCompletionNotificationKey(key)) return

  const threadTitle =
    state.threads.find((thread) => thread.id === threadId)?.title?.trim() ||
    i18n.t('common:untitledThread')

  const reasonText = reason === 'completed'
    ? i18n.t('common:turnCompleteNotificationBody', { title: threadTitle })
    : i18n.t(`common:turnTerminalNotificationBody_${reason}`, { title: threadTitle })
  void window.workwise
    .showTurnCompleteNotification({
      threadId,
      turnId: turnId ?? undefined,
      approvalId: approvalId ?? undefined,
      reason,
      activeThread: state.route === 'chat' && state.activeThreadId === threadId,
      title: reason === 'completed'
        ? i18n.t('common:turnCompleteNotificationTitle')
        : i18n.t(`common:turnTerminalNotificationTitle_${reason}`),
      body: reasonText
    })
    .then((result) => {
      if (result.ok || typeof window.workwise?.logError !== 'function') return
      void window.workwise.logError('notification', 'Turn completion notification failed', {
        message: result.message,
        threadId
      }).catch(() => undefined)
    })
    .catch((error: unknown) => {
      if (typeof window.workwise?.logError !== 'function') return
      void window.workwise.logError('notification', 'Turn completion notification failed', {
        message: error instanceof Error ? error.message : String(error),
        threadId
      }).catch(() => undefined)
    })
}

/**
 * Subtract human approval / user_input pause intervals from wall-clock turn
 * duration so leaving a turn parked at "Waiting for approval" for hours never
 * inflates the reported AI execution time (e.g. "3h11m · 1 step").
 */
export function computeHumanPauseMsForTurn(
  blocks: readonly ChatBlock[],
  userId: string,
  endMs: number
): number {
  const userIndex = blocks.findIndex((block) => block.kind === 'user' && block.id === userId)
  if (userIndex < 0) return 0
  let pausedMs = 0
  for (let i = userIndex + 1; i < blocks.length; i += 1) {
    const block = blocks[i]!
    if (block.kind === 'user') break
    if (block.kind !== 'approval' && block.kind !== 'user_input') continue
    const pauseStart = block.createdAt ? Date.parse(block.createdAt) : Number.NaN
    if (!Number.isFinite(pauseStart)) continue
    let pauseEnd = endMs
    const isResolved =
      (block.kind === 'approval' && block.status !== 'pending') ||
      (block.kind === 'user_input' && block.status !== 'pending')
    if (isResolved) {
      let nextTimestamp = Number.NaN
      for (let j = i + 1; j < blocks.length; j += 1) {
        const next = blocks[j]!
        if (next.kind === 'user') break
        const candidate = next.createdAt ? Date.parse(next.createdAt) : Number.NaN
        if (Number.isFinite(candidate) && candidate >= pauseStart) {
          nextTimestamp = candidate
          break
        }
      }
      if (Number.isFinite(nextTimestamp)) pauseEnd = nextTimestamp
      else continue
    }
    if (pauseEnd > pauseStart) {
      pausedMs += pauseEnd - pauseStart
    }
  }
  return pausedMs
}

/**
 * Compute the patch that finalizes timing for the current in-progress turn.
 * No-op if there is no current turn or its start time was not recorded.
 */
export function finalizeTurnTiming(state: ChatState): Partial<ChatState> {
  const userId = state.currentTurnUserId
  if (!userId) return {}
  const startedAt = state.turnStartedAtByUserId[userId]
  const clock = turnActiveClocks.get(userId)
  turnActiveClocks.delete(userId)
  if (typeof startedAt !== 'number') {
    return { currentTurnUserId: null }
  }
  const now = Date.now()
  const rawElapsed = Math.max(0, now - startedAt)
  const pausedMs = computeHumanPauseMsForTurn(state.blocks, userId, now)
  const wallActiveMs = Math.max(0, rawElapsed - pausedMs)
  let finalizedMs = wallActiveMs
  if (clock) {
    const tailDelta = Math.min(Math.max(0, now - clock.lastHeartbeatAt), MAX_ACTIVE_TURN_TICK_GAP_MS)
    const sleepCappedMs = Math.max(0, clock.elapsedMs + tailDelta - pausedMs)
    // Use the sleep-capped clock when wall clock jumped far past observed heartbeats (OS sleep).
    if (wallActiveMs - sleepCappedMs > MAX_ACTIVE_TURN_TICK_GAP_MS) {
      finalizedMs = sleepCappedMs
    }
  }
  return {
    currentTurnUserId: null,
    turnDurationByUserId: {
      ...state.turnDurationByUserId,
      [userId]: finalizedMs
    }
  }
}

function notifyTurnComplete(threadId: string | null, state: ChatState, dedupeKey: string): void {
  notifyTerminal(threadId, state, 'completed', state.currentTurnId, null, dedupeKey)
}

export function flushLiveBlocks(state: ChatState, base: Partial<ChatState> = {}): Partial<ChatState> {
  const nextBlocks = [...state.blocks]
  const now = Date.now()
  const createdAt = new Date(now).toISOString()
  if (state.liveReasoning.trim()) {
    nextBlocks.push({ kind: 'reasoning', id: `r-${now}`, createdAt, text: state.liveReasoning })
  }
  if (state.liveAssistant.trim()) {
    nextBlocks.push({ kind: 'assistant', id: `a-${now}`, createdAt, text: state.liveAssistant })
  }
  if (nextBlocks.length === state.blocks.length) return base
  return {
    ...base,
    blocks: nextBlocks,
    liveReasoning: '',
    liveAssistant: ''
  }
}

function goalStatusText(status: string): string {
  switch (status) {
    case 'active':
      return i18n.t('common:goalStatusActive')
    case 'paused':
      return i18n.t('common:goalStatusPaused')
    case 'blocked':
      return i18n.t('common:goalStatusBlocked')
    case 'usageLimited':
      return i18n.t('common:goalStatusUsageLimited')
    case 'budgetLimited':
      return i18n.t('common:goalStatusBudgetLimited')
    case 'complete':
      return i18n.t('common:goalStatusComplete')
    default:
      return status
  }
}

function goalTimelineText(goal: NonNullable<ChatState['activeThreadGoal']> | null, cleared?: boolean): string {
  if (!goal || cleared) return i18n.t('common:goalClearedTimeline')
  return i18n.t('common:goalUpdatedTimeline', {
    status: goalStatusText(goal.status),
    objective: goal.objective
  })
}

export function shouldOpenSettingsForError(error: unknown): boolean {
  const action = describeRuntimeError(error).settingsAction
  return action === 'agents' || action === 'providers'
}

export function settingsSectionForError(error: unknown): 'agents' | 'providers' {
  return describeRuntimeError(error).settingsAction ?? 'agents'
}

export function looksLikeActiveTurnError(error: unknown): boolean {
  const raw = error instanceof Error ? error.message : String(error ?? '')
  return raw.toLowerCase().includes('active turn')
}

export function isCodeThread(
  thread: NormalizedThread,
  clawChannels: ClawImChannelV1[] = []
): boolean {
  const workspace = normalizeWorkspaceRoot(thread.workspace)
  return Boolean(workspace) &&
    thread.archived !== true &&
    !isInternalTemporaryWorkspace(thread.workspace) &&
    !isClawWorkspacePath(thread.workspace) &&
    (thread.domain === undefined || thread.domain === 'code') &&
    thread.title.trim() !== WRITE_ASSISTANT_THREAD_TITLE &&
    !isClawThread(thread, clawChannels) &&
    !isWriteThreadId(thread.id) &&
    !isSddAssistantThread(thread) &&
    !isDesignAssistantThread(thread) &&
    !isKnowledgeAssistantThread(thread)
}

export function latestThread(threads: NormalizedThread[]): NormalizedThread | null {
  return [...threads].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0] ?? null
}

function normalizeFilePathForMatch(path?: string | null): string {
  return path?.trim().replace(/\\/g, '/').replace(/\/+$/, '') ?? ''
}

function isAbsoluteFilePath(path: string): boolean {
  return path.startsWith('/') || /^[A-Za-z]:\//.test(path)
}

function resolveWriteToolFilePath(filePath: string | undefined, workspaceRoot: string): string {
  const raw = normalizeFilePathForMatch(filePath)
  if (!raw) return ''
  if (isAbsoluteFilePath(raw)) return raw
  return `${normalizeFilePathForMatch(workspaceRoot)}/${raw.replace(/^\.?\//, '')}`
}

function notifyWriteWorkspaceFileRefresh(
  get: () => ChatState,
  event?: Pick<ToolEventPayload, 'filePath' | 'status' | 'toolKind'>
): void {
  if (get().route !== 'write') return
  if (event && (event.toolKind !== 'file_change' || event.status !== 'success')) return

  const writeState = useWriteWorkspaceStore.getState()
  const workspaceRoot = normalizeFilePathForMatch(writeState.workspaceRoot)
  const activeFilePath = normalizeFilePathForMatch(writeState.activeFilePath)
  if (!workspaceRoot || !activeFilePath) return

  const candidatePath = resolveWriteToolFilePath(event?.filePath, workspaceRoot)
  const hasCandidate = candidatePath.length > 0
  const candidateInWorkspace = hasCandidate
    ? candidatePath === workspaceRoot || candidatePath.startsWith(`${workspaceRoot}/`)
    : true
  if (!candidateInWorkspace) return

  void useWriteWorkspaceStore.getState().refreshWorkspace(workspaceRoot)

  // Only sync the open editor buffer on a confirmed file_change tool event for the active file,
  // and NEVER with force:true — unsaved user edits or active conflict reviews must be preserved.
  if (!event || !hasCandidate || candidatePath !== activeFilePath) return
  void useWriteWorkspaceStore.getState().syncActiveFileFromDisk(workspaceRoot, {
    path: activeFilePath,
    animate: true,
    force: false
  })
}

function runtimeStatusText(event: RuntimeStatusEventPayload): string {
  if (event.kind === 'tool_result_upload_wait') {
    return i18n.t('common:toolUploadWaitStatus', { count: event.toolResultCount ?? 0 })
  }
  if (event.kind === 'tool_catalog_changed') {
    return i18n.t('common:toolCatalogChangedStatus')
  }
  if (event.kind === 'tool_storm_suppressed') {
    return i18n.t('common:toolStormSuppressedStatus', {
      tool: event.toolName ?? 'tool'
    })
  }
  if (event.kind === 'compaction_summary_fallback') {
    return i18n.t('common:compactionSummaryFallbackStatus')
  }
  return event.message?.trim() || ''
}

function runtimeErrorPayloadToError(event: {
  message: string
  code?: string
  details?: unknown
  severity?: string
}): Error {
  return new Error(JSON.stringify({
    ...(event.code ? { code: event.code } : {}),
    message: event.message,
    ...(event.details !== undefined ? { details: event.details } : {}),
    ...(event.severity ? { severity: event.severity } : {})
  }))
}

function upsertRuntimeErrorBlock(blocks: ChatBlock[], block: Extract<ChatBlock, { kind: 'system' }>): ChatBlock[] {
  const index = blocks.findIndex((candidate) => candidate.kind === 'system' && candidate.id === block.id)
  if (index < 0) return [...blocks, block]
  const next = [...blocks]
  next[index] = block
  return next
}

let lastWatchdogHeartbeatAt = 0
const WATCHDOG_HEARTBEAT_MIN_INTERVAL_MS = 5_000

function touchBusyWatchdog(
  set: (partial: Partial<ChatState> | ((state: ChatState) => Partial<ChatState>)) => void,
  get: () => ChatState
): void {
  const state = get()
  if (!state.busy || hasPendingHumanControl(state.blocks)) return
  const now = Date.now()
  touchActiveTurnClock(state.currentTurnUserId, now)
  if (now - lastWatchdogHeartbeatAt < WATCHDOG_HEARTBEAT_MIN_INTERVAL_MS) return
  lastWatchdogHeartbeatAt = now
  armBusyWatchdog(set, get)
}

export function armBusyWatchdog(
  set: (partial: Partial<ChatState> | ((state: ChatState) => Partial<ChatState>)) => void,
  get: () => ChatState
): void {
  // Never arm the stuck-turn watchdog while waiting for human approval or
  // human input: firing recoverActiveTurn while waiting for the user causes
  // spurious recovery banners and premature timeout aborts.
  if (hasPendingHumanControl(get().blocks)) {
    clearBusyWatchdog()
    return
  }
  lastWatchdogHeartbeatAt = Date.now()
  armBusyWatchdogImpl(set, get, {
    timeoutMs: BUSY_WATCHDOG_MS,
    maxAttempts: MAX_BUSY_RECOVERY_ATTEMPTS,
    finalizeBusyState: finalizeTurnTiming,
    // Settle stuck running/pending blocks alongside the live flush: a
    // timed-out turn that leaves a tool block "running" keeps
    // hasPendingRuntimeWork true, which queues every later message
    // forever ("queued, sends after current reply") with nothing to
    // drain it.
    flushLiveBlocks: (state, base) => {
      const flushed = flushLiveBlocks(state, base)
      const blocks = settlePendingRuntimeWorkAfterInterrupt(flushed.blocks ?? state.blocks)
      return { ...flushed, blocks }
    },
    busyTimeoutMessage: () => i18n.t('common:busyTimeout', { minutes: Math.round((BUSY_WATCHDOG_MS * MAX_BUSY_RECOVERY_ATTEMPTS) / 60_000) })
  })
}

export function syncTurnCompletionPoll(
  set: (partial: Partial<ChatState> | ((state: ChatState) => Partial<ChatState>)) => void,
  get: () => ChatState
): void {
  syncTurnCompletionPollImpl(set, get, {
    loadThreadState: async (state, threadId) => {
      const provider = getProvider()
      return provider.getThreadDetail(threadId)
    },
    threadLooksRunning: threadSnapshotLooksRunning,
    onWaitingApprovals: async (approvals, state, setState) => {
      for (const approval of approvals) {
        notifyTerminal(
          approval.threadId,
          state,
          'waiting_approval',
          approval.turnId,
          approval.approvalId
        )
      }
      setState((snapshot) => {
        const unreadThreadIds = { ...snapshot.unreadThreadIds }
        for (const approval of approvals) unreadThreadIds[approval.threadId] = true
        return { unreadThreadIds }
      })
    },
    onCompletedThreads: async (doneThreads, state, setState, getState) => {
      for (const done of doneThreads) {
        const reason = terminalReasonForTurnSnapshot(done.turnStatus, done.turnError)
        notifyTerminal(
          done.threadId,
          state,
          reason,
          done.turnId,
          null,
          done.turnId
            ? terminalNotificationDedupeKey({
                reason,
                threadId: done.threadId,
                turnId: done.turnId
              })
            : completionNotificationDedupeKeyForWatchedThread(done.threadId)
        )
        clearWatchedCompletionNotification(done.threadId)
      }
      setState((snapshot) => {
        const watchTurnCompletion = { ...snapshot.watchTurnCompletion }
        const unreadThreadIds = { ...snapshot.unreadThreadIds }
        const liveUsageByThreadId = { ...(snapshot.liveUsageByThreadId ?? {}) }
        for (const done of doneThreads) {
          delete watchTurnCompletion[done.threadId]
          delete liveUsageByThreadId[done.threadId]
          unreadThreadIds[done.threadId] = true
        }
        return { watchTurnCompletion, unreadThreadIds, liveUsageByThreadId }
      })
      void getState().refreshThreads()
    }
  })
}

export type ThreadEventSinkBinding = {
  threadId?: string
  signal?: AbortSignal
  /**
   * Seq the subscription replays from. Deltas at or below this floor are
   * duplicates of text already in the timeline (a replayed backlog or a
   * re-delivered live event) and are dropped instead of appended, so a
   * stale cursor can no longer re-stream the whole conversation into the
   * live bubble.
   */
  sinceSeq?: number
}

export function buildThreadEventSink(
  set: (partial: Partial<ChatState> | ((state: ChatState) => Partial<ChatState>)) => void,
  get: () => ChatState,
  binding: ThreadEventSinkBinding = {}
): ThreadEventSink {
  const boundThreadId = binding.threadId?.trim() ?? ''
  let appliedDeltaSeqFloor = binding.sinceSeq ?? 0
  let appliedUsageDeltaSeqFloor = binding.sinceSeq ?? 0
  const isCurrentStream = (): boolean => {
    if (binding.signal?.aborted) return false
    return !boundThreadId || get().activeThreadId === boundThreadId
  }
  const isCurrentTurn = (turnId?: string): boolean => {
    const currentTurnId = get().currentTurnId?.trim()
    const eventTurnId = turnId?.trim()
    if (eventTurnId) return currentTurnId === eventTurnId
    return Boolean(currentTurnId)
  }

  return {
    onRunActivity: (activity) => {
      if (!isCurrentStream() || (activity && activity.threadId !== get().activeThreadId)) return
      set({ runActivity: activity })
    },
    onConversationItem: (block) => {
      if (!isCurrentStream()) return
      set(state => {
        const index = state.blocks.findIndex(existing => existing.id === block.id)
        return { blocks: index < 0 ? [...state.blocks, block] : state.blocks.map((existing, i) => i === index ? block : existing) }
      })
    },
    onReplayReset: () => {
      if (!isCurrentStream() || !boundThreadId) return
      void get().selectThread(boundThreadId)
    },
    onSeq: (seq) => {
      if (!isCurrentStream()) return
      resetBusyRecoveryAttempts()
      touchBusyWatchdog(set, get)
      // Monotonic: heartbeats and replays must never rewind the cursor —
      // a rewound lastSeq becomes the next subscription's since_seq and
      // replays history.
      set((s) => ({
        lastSeq: Math.max(s.lastSeq, seq),
        error: clearRuntimeStreamRecoveringError(s.error)
      }))
    },
    onUserMessage: (ev) =>
      set((s) => {
        if (!isCurrentStream()) return {}
        if (ev.metadataOnly) return { blocks: upsertUserBlock(s.blocks, ev) }
        resetBusyRecoveryAttempts()
        const flushed = flushLiveBlocks(s)
        const baseBlocks = flushed.blocks ?? s.blocks
        const optimisticCurrentUserId = s.currentTurnUserId
        const reconciledBlocks =
          optimisticCurrentUserId &&
          optimisticCurrentUserId !== ev.itemId &&
          baseBlocks.some((block) => block.kind === 'user' && block.id === optimisticCurrentUserId)
            ? reconcileOptimisticUserBlock(
                baseBlocks,
                optimisticCurrentUserId,
                ev.itemId,
                ev.text,
                ev.modelLabel
              )
            : baseBlocks
        const nextBlocks = upsertUserBlock(reconciledBlocks, ev)
        const startedAt = runtimeEventStartedAt(ev.createdAt)
        armBusyWatchdog(set, get)
        return {
          ...flushed,
          blocks: nextBlocks,
          busy: true,
          currentTurnId: ev.turnId ?? s.currentTurnId,
          currentTurnUserId: ev.itemId,
          ...(s.activeThreadId && ev.turnId && s.liveUsageByThreadId?.[s.activeThreadId]?.turnId !== ev.turnId
            ? {
                liveUsageByThreadId: {
                  ...(s.liveUsageByThreadId ?? {}),
                  [s.activeThreadId]: emptyLiveUsageProjection(ev.turnId)
                }
              }
            : {}),
          turnStartedAtByUserId: {
            ...s.turnStartedAtByUserId,
            [ev.itemId]: s.turnStartedAtByUserId[ev.itemId] ?? startedAt
          },
          error: null,
          runtimeErrorDetail: null
        }
      }),
    onDeltas: (rawDeltas) => {
      if (!isCurrentStream()) return
      const storeDeltaFloor = typeof get().lastAppliedDeltaSeq === 'number' ? get().lastAppliedDeltaSeq! : 0
      if (storeDeltaFloor > appliedDeltaSeqFloor) {
        appliedDeltaSeqFloor = storeDeltaFloor
      }
      const deltas: typeof rawDeltas = []
      for (const delta of rawDeltas) {
        if (typeof delta.seq === 'number') {
          if (delta.seq <= appliedDeltaSeqFloor) continue
          appliedDeltaSeqFloor = delta.seq
        }
        deltas.push(delta)
      }
      if (deltas.length === 0) return
      set((s) => {
        resetBusyRecoveryAttempts()
        const seqs = deltas
          .map((delta) => delta.seq)
          .filter((value): value is number => typeof value === 'number')
        const nextLastSeq = seqs.length > 0 ? Math.max(s.lastSeq, ...seqs) : s.lastSeq
        const nextAppliedDeltaSeq =
          seqs.length > 0 ? Math.max(s.lastAppliedDeltaSeq ?? 0, ...seqs) : (s.lastAppliedDeltaSeq ?? 0)
        const base: Partial<ChatState> = {
          error: null,
          runtimeErrorDetail: null,
          ...(nextLastSeq !== s.lastSeq ? { lastSeq: nextLastSeq } : {}),
          ...(nextAppliedDeltaSeq !== (s.lastAppliedDeltaSeq ?? 0)
            ? { lastAppliedDeltaSeq: nextAppliedDeltaSeq }
            : {})
        }
        // When deltas arrive but busy is false (e.g. switching back to a running
        // thread or SSE stream recovered from a transient error), restore the
        // busy flag so the interrupt button reappears.
        if (!s.busy) {
          base.busy = true
          armBusyWatchdog(set, get)
        } else {
          touchBusyWatchdog(set, get)
        }
        let liveReasoning = s.liveReasoning
        let liveAssistant = s.liveAssistant
        let liveUsage = s.activeThreadId && s.currentTurnId
          ? s.liveUsageByThreadId?.[s.activeThreadId]
          : undefined
        let nextReasoningFirstAtByUserId = s.turnReasoningFirstAtByUserId
        let nextReasoningLastAtByUserId = s.turnReasoningLastAtByUserId
        const userId = s.currentTurnUserId
        for (const delta of deltas) {
          if (s.activeThreadId && s.currentTurnId) {
            liveUsage = applyLiveUsageDelta(liveUsage, s.currentTurnId, delta.text)
          }
          if (delta.kind === 'agent_reasoning') {
            liveReasoning += delta.text
            if (userId) {
              const now = Date.now()
              if (typeof nextReasoningFirstAtByUserId[userId] !== 'number') {
                nextReasoningFirstAtByUserId =
                  nextReasoningFirstAtByUserId === s.turnReasoningFirstAtByUserId
                    ? { ...s.turnReasoningFirstAtByUserId, [userId]: now }
                    : { ...nextReasoningFirstAtByUserId, [userId]: now }
              }
              nextReasoningLastAtByUserId =
                nextReasoningLastAtByUserId === s.turnReasoningLastAtByUserId
                  ? { ...s.turnReasoningLastAtByUserId, [userId]: now }
                  : { ...nextReasoningLastAtByUserId, [userId]: now }
            }
            continue
          }
          liveAssistant += delta.text
        }
        return {
          ...base,
          ...(s.activeThreadId && liveUsage
            ? { liveUsageByThreadId: { ...(s.liveUsageByThreadId ?? {}), [s.activeThreadId]: liveUsage } }
            : {}),
          ...(liveReasoning !== s.liveReasoning ? { liveReasoning } : {}),
          ...(liveAssistant !== s.liveAssistant ? { liveAssistant } : {}),
          ...(nextReasoningFirstAtByUserId !== s.turnReasoningFirstAtByUserId
            ? { turnReasoningFirstAtByUserId: nextReasoningFirstAtByUserId }
            : {}),
          ...(nextReasoningLastAtByUserId !== s.turnReasoningLastAtByUserId
            ? { turnReasoningLastAtByUserId: nextReasoningLastAtByUserId }
            : {})
        }
      })
    },
    onTool: (ev) => {
      if (!isCurrentStream()) return
      notifyWriteWorkspaceFileRefresh(get, ev)
      set((s) => {
        resetBusyRecoveryAttempts()
        // Restore busy state on tool events (same reasoning as onDelta).
        const base: Partial<ChatState> = {}
        if (!s.busy) {
          base.busy = true
          armBusyWatchdog(set, get)
        } else {
          touchBusyWatchdog(set, get)
        }
        const idx = s.blocks.findIndex((b) => b.kind === 'tool' && b.id === ev.itemId)
        if (idx >= 0) {
          const cur = s.blocks[idx]
          if (cur.kind !== 'tool') return { ...base }
          const next: ToolBlock = {
            ...cur,
            summary: ev.summary || cur.summary,
            status: ev.status,
            toolKind: ev.toolKind ?? cur.toolKind,
            detail: ev.detail ?? cur.detail,
            filePath: ev.filePath ?? cur.filePath,
            meta: ev.meta ?? cur.meta
          }
          const blocks = [...s.blocks]
          blocks[idx] = next
          return {
            ...base,
            blocks,
            error: null,
            runtimeErrorDetail: null
          }
        }
        // New tool — flush pending live reasoning/assistant first so each
        // reasoning segment becomes its own timeline block in chronological
        // order, rather than collapsing into one giant trailing block.
        const flushed = flushLiveBlocks(s)
        const baseBlocks = flushed.blocks ?? s.blocks
        const block: ToolBlock = {
          kind: 'tool',
          id: ev.itemId,
          createdAt: new Date().toISOString(),
          summary: ev.summary,
          status: ev.status,
          toolKind: ev.toolKind,
          detail: ev.detail,
          filePath: ev.filePath,
          meta: ev.meta
        }
        return {
          ...base,
          ...flushed,
          blocks: [...baseBlocks, block],
          error: null,
          runtimeErrorDetail: null
        }
      })
    },
    onCompaction: (ev) => {
      if (!isCurrentStream()) return
      set((s) => {
        resetBusyRecoveryAttempts()
        const base: Partial<ChatState> = {}
        if (!s.busy && ev.status === 'running') {
          base.busy = true
          armBusyWatchdog(set, get)
        }
        const idx = s.blocks.findIndex((b) => b.kind === 'compaction' && b.id === ev.itemId)
        if (idx >= 0) {
          const cur = s.blocks[idx]
          if (cur.kind !== 'compaction') return { ...base }
          const next: CompactionBlock = {
            ...cur,
            summary: ev.summary || cur.summary,
            status: ev.status,
            detail: ev.detail ?? cur.detail,
            auto: ev.auto ?? cur.auto,
            messagesBefore: ev.messagesBefore ?? cur.messagesBefore,
            messagesAfter: ev.messagesAfter ?? cur.messagesAfter,
            createdAt: cur.createdAt ?? ev.createdAt
          }
          const blocks = [...s.blocks]
          blocks[idx] = next
          return {
            ...base,
            blocks,
            error: clearRuntimeStreamRecoveringError(s.error)
          }
        }
        const flushed = flushLiveBlocks(s)
        const baseBlocks = flushed.blocks ?? s.blocks
        const block: CompactionBlock = {
          kind: 'compaction',
          id: ev.itemId,
          createdAt: ev.createdAt ?? new Date().toISOString(),
          summary: ev.summary,
          status: ev.status,
          detail: ev.detail,
          auto: ev.auto,
          messagesBefore: ev.messagesBefore,
          messagesAfter: ev.messagesAfter
        }
        return {
          ...base,
          ...flushed,
          blocks: [...baseBlocks, block],
          error: clearRuntimeStreamRecoveringError(s.error)
        }
      })
    },
    onReview: (ev: ReviewEventPayload) => {
      if (!isCurrentStream()) return
      set((s) => {
        resetBusyRecoveryAttempts()
        const base: Partial<ChatState> = {}
        if (!s.busy && ev.status === 'running') {
          base.busy = true
          armBusyWatchdog(set, get)
        }
        const idx = s.blocks.findIndex((b) => b.kind === 'review' && b.id === ev.itemId)
        if (idx >= 0) {
          const cur = s.blocks[idx]
          if (cur.kind !== 'review') return { ...base }
          const next: ReviewBlock = {
            ...cur,
            title: ev.title || cur.title,
            status: ev.status,
            target: ev.target ?? cur.target,
            reviewText: ev.reviewText ?? cur.reviewText,
            output: ev.output ?? cur.output,
            createdAt: cur.createdAt ?? ev.createdAt
          }
          const blocks = [...s.blocks]
          blocks[idx] = next
          return {
            ...base,
            blocks,
            error: clearRuntimeStreamRecoveringError(s.error)
          }
        }
        const flushed = flushLiveBlocks(s)
        const baseBlocks = flushed.blocks ?? s.blocks
        const block: ReviewBlock = {
          kind: 'review',
          id: ev.itemId,
          createdAt: ev.createdAt ?? new Date().toISOString(),
          title: ev.title,
          status: ev.status,
          target: ev.target,
          reviewText: ev.reviewText,
          output: ev.output
        }
        return {
          ...base,
          ...flushed,
          blocks: [...baseBlocks, block],
          error: clearRuntimeStreamRecoveringError(s.error)
        }
      })
    },
    onApproval: (req) => {
      if (!isCurrentStream()) return
      resetBusyRecoveryAttempts()
      clearBusyWatchdog()
      const approvalState = get()
      notifyTerminal(
        req.threadId ?? approvalState.activeThreadId,
        approvalState,
        'waiting_approval',
        req.turnId ?? approvalState.currentTurnId,
        req.approvalId
      )
      set((s) => {
        if (!isCurrentStream()) return {}
        if (s.blocks.some((b) => b.kind === 'approval' && b.approvalId === req.approvalId)) {
          return {}
        }
        const flushed = flushLiveBlocks(s)
        const baseBlocks = flushed.blocks ?? s.blocks
        return {
          ...flushed,
          blocks: [
            ...baseBlocks,
            {
              kind: 'approval',
              id: `approval-${req.approvalId}`,
              createdAt: new Date().toISOString(),
              approvalId: req.approvalId,
              ...(req.requestHash ? { requestHash: req.requestHash } : {}),
              summary: req.summary,
              toolName: req.toolName,
              status: 'pending' as const,
              ...(req.meta ? { meta: req.meta } : {})
            }
          ],
          error: clearRuntimeStreamRecoveringError(s.error)
        }
      })
    },
    onApprovalStatus: (ev) => {
      if (!isCurrentStream()) return
      resetBusyRecoveryAttempts()
      set((s) => ({
        error: clearRuntimeStreamRecoveringError(s.error),
        blocks: s.blocks.map((b) =>
          b.kind === 'approval' && b.approvalId === ev.approvalId
            ? { ...b, status: ev.status, errorMessage: undefined }
            : b
        )
      }))
      const current = get()
      if (current.busy && !hasPendingHumanControl(current.blocks)) {
        armBusyWatchdog(set, get)
      }
    },
    onUserInput: (req) => {
      if (!isCurrentStream()) return
      resetBusyRecoveryAttempts()
      clearBusyWatchdog()
      set((s) => {
        if (s.blocks.some((b) => b.kind === 'user_input' && b.requestId === req.requestId)) {
          return {}
        }
        const flushed = flushLiveBlocks(s)
        const baseBlocks = flushed.blocks ?? s.blocks
        return {
          ...flushed,
          blocks: [
            ...baseBlocks,
            {
              kind: 'user_input',
              id: req.itemId,
              createdAt: new Date().toISOString(),
              requestId: req.requestId,
              questions: req.questions,
              status: 'pending' as const
            }
          ],
          error: clearRuntimeStreamRecoveringError(s.error)
        }
      })
    },
    onUserInputStatus: (ev) => {
      if (!isCurrentStream()) return
      resetBusyRecoveryAttempts()
      set((s) => ({
        error: clearRuntimeStreamRecoveringError(s.error),
        blocks: s.blocks.map((b) =>
          b.kind === 'user_input' && b.id === ev.itemId
            ? b.status === 'submitted' && ev.status === 'error' && isUserInputInterruptError(ev.errorMessage)
              ? b
              : {
                  ...b,
                  status: ev.status,
                  answers: ev.answers ?? b.answers,
                  errorMessage: ev.errorMessage ?? b.errorMessage
                }
            : b
        )
      }))
      const current = get()
      if (ev.status === 'submitted' && current.busy && !hasPendingHumanControl(current.blocks)) {
        armBusyWatchdog(set, get)
      }
    },
    onRuntimeStatus: (ev) => {
      if (!isCurrentStream()) return
      set((s) => {
        resetBusyRecoveryAttempts()
        const base: Partial<ChatState> = {}
        if (!s.busy) {
          base.busy = true
          armBusyWatchdog(set, get)
        } else {
          touchBusyWatchdog(set, get)
        }
        const flushed = flushLiveBlocks(s)
        const baseBlocks = flushed.blocks ?? s.blocks
        const text = runtimeStatusText(ev)
        const block: ChatBlock = {
          kind: 'system',
          id: ev.itemId,
          createdAt: ev.createdAt ?? new Date().toISOString(),
          text
        }
        const idx = baseBlocks.findIndex((candidate) => candidate.kind === 'system' && candidate.id === ev.itemId)
        const blocks = [...baseBlocks]
        if (idx >= 0) blocks[idx] = block
        else blocks.push(block)
        return {
          ...base,
          ...flushed,
          blocks,
          error: clearRuntimeStreamRecoveringError(s.error)
        }
      })
    },
    onRuntimeError: (ev) => {
      if (!isCurrentStream()) return
      resetBusyRecoveryAttempts()
      set((s) => {
        const flushed = flushLiveBlocks(s)
        const baseBlocks = flushed.blocks ?? s.blocks
        const view = describeRuntimeError(runtimeErrorPayloadToError(ev))
        const block: Extract<ChatBlock, { kind: 'system' }> = {
          kind: 'system',
          id: ev.itemId,
          createdAt: ev.createdAt ?? new Date().toISOString(),
          text: view.summary,
          ...(view.code ? { code: view.code } : {}),
          ...(view.detail ? { detail: view.detail } : {}),
          severity: ev.severity ?? 'error'
        }
        return {
          ...flushed,
          blocks: upsertRuntimeErrorBlock(baseBlocks, block),
          error: clearRuntimeStreamRecoveringError(s.error)
        }
      })
    },
    onAttachmentEvidence: (ev) => {
      if (!isCurrentStream()) return
      resetBusyRecoveryAttempts()
      set((s) => {
        let changed = false
        const blocks = s.blocks.map((block) => {
          const next = projectAttachmentEvidence(block, ev)
          if (next !== block) changed = true
          return next
        })
        return changed
          ? { blocks, error: clearRuntimeStreamRecoveringError(s.error) }
          : {}
      })
    },
    onGoal: (ev) => {
      if (!isCurrentStream()) return
      if (!ev.threadId) return
      resetBusyRecoveryAttempts()
      set((s) => {
        const currentThread = s.activeThreadId === ev.threadId
        const updatedAt = ev.goal?.updatedAt ?? ev.createdAt ?? new Date().toISOString()
        const nextThreads = s.threads.map((thread) =>
          thread.id === ev.threadId
            ? {
                ...thread,
                goal: ev.goal,
                updatedAt
              }
            : thread
        )
        if (!currentThread) {
          return { threads: nextThreads }
        }
        const flushed = flushLiveBlocks(s)
        const baseBlocks = flushed.blocks ?? s.blocks
        const block: ChatBlock = {
          kind: 'system',
          id: `goal-${ev.threadId}-${updatedAt}-${ev.goal?.status ?? 'cleared'}`,
          createdAt: updatedAt,
          text: goalTimelineText(ev.goal, ev.cleared)
        }
        return {
          ...flushed,
          activeThreadGoal: ev.goal,
          threads: nextThreads,
          blocks: [...baseBlocks, block],
          error: clearRuntimeStreamRecoveringError(s.error)
        }
      })
    },
    onTodos: (ev) => {
      if (!isCurrentStream()) return
      if (!ev.threadId) return
      resetBusyRecoveryAttempts()
      set((s) => {
        const currentThread = s.activeThreadId === ev.threadId
        const todos = ev.cleared ? null : ev.todos
        const updatedAt = todos?.updatedAt ?? ev.createdAt ?? new Date().toISOString()
        const nextThreads = s.threads.map((thread) =>
          thread.id === ev.threadId
            ? {
                ...thread,
                todos,
                updatedAt
              }
            : thread
        )
        return currentThread
          ? {
              activeThreadTodos: todos,
              threads: nextThreads,
              error: clearRuntimeStreamRecoveringError(s.error)
            }
          : { threads: nextThreads }
      })
    },
    onTurnComplete: (options) => {
      if (!isCurrentStream()) return
      if (!isCurrentTurn(options?.turnId)) return
      resetBusyRecoveryAttempts()
      clearBusyWatchdog()
      const completedState = get()
      const completedThreadId = completedState.activeThreadId
      const completedTurnId = completedState.currentTurnId
      const completedKey = completedState.currentTurnId
        ? `turn:${completedThreadId ?? 'unknown'}:${completedState.currentTurnId}`
        : `active:${completedThreadId ?? 'unknown'}:${completedState.lastSeq}`
      const pendingMirror = takePendingClawFeishuMirror(completedTurnId)
      const assistantMirrorText =
        pendingMirror
          ? collectAssistantTextForTurn(
              completedState.blocks,
              pendingMirror.userBlockId,
              completedState.liveAssistant
            )
          : ''
      set((s) => {
        const base = flushLiveBlocks(s, {
          ...finalizeTurnTiming(s),
          error: null,
          currentTurnId: null
        })
        if (s.busy) base.busy = false
        base.blocks = expirePendingApprovals(base.blocks ?? s.blocks)
        const id = s.activeThreadId
        if (id) {
          const w = { ...s.watchTurnCompletion }
          delete w[id]
          clearWatchedCompletionNotification(id)
          base.watchTurnCompletion = w
          const u = { ...s.unreadThreadIds }
          delete u[id]
          base.unreadThreadIds = u
          const liveUsageByThreadId = { ...(s.liveUsageByThreadId ?? {}) }
          delete liveUsageByThreadId[id]
          base.liveUsageByThreadId = liveUsageByThreadId
        }
        return base
      })
      if (pendingMirror && assistantMirrorText && typeof window.workwise?.mirrorClawChannelMessage === 'function') {
        void window.workwise.mirrorClawChannelMessage(
          pendingMirror.threadId,
          assistantMirrorText,
          'assistant',
          {
            turnId: completedTurnId ?? undefined,
            requestText: pendingMirror.userText
          }
        ).catch(() => undefined)
      }
      notifyTerminal(
        options?.threadId ?? completedThreadId,
        completedState,
        options?.reason ?? 'completed',
        options?.turnId ?? completedTurnId,
        null,
        completedKey
      )
      syncTurnCompletionPoll(set, get)
      void get().refreshThreads()
      void get().drainQueuedMessages()
    },
    onError: (err, options) => {
      if (!isCurrentStream()) return
      const terminal = options?.terminal === true
      const message = formatRuntimeError(err)
      const interrupted = isInterruptSettledError(err)
      if ((terminal || interrupted) && !isCurrentTurn(options?.turnId)) return
      resetBusyRecoveryAttempts()
      clearBusyWatchdog()
      const state = get()
      const detail = runtimeErrorDetail(err)
      if (terminal || interrupted) {
        const reason = options?.terminalReason ?? (interrupted ? 'aborted' : 'error')
        notifyTerminal(
          options?.threadId ?? state.activeThreadId,
          state,
          reason,
          options?.turnId ?? state.currentTurnId
        )
      }
      takePendingClawFeishuMirror(state.currentTurnId)
      set((s) => {
        const wasBusy = s.busy
        const shouldSettleTurn = terminal || !wasBusy || interrupted
        const out = flushLiveBlocks(s, {
          ...(shouldSettleTurn ? finalizeTurnTiming(s) : {}),
          error: interrupted ? null : message,
          runtimeErrorDetail: interrupted ? null : detail || null
        })
        // Keep the busy flag if the turn was active — the interrupt button
        // should stay visible so the user can interrupt a stuck turn. The
        // watchdog (re-armed below) will eventually time out if the turn
        // never recovers.
        if (shouldSettleTurn) {
          out.busy = false
          out.currentTurnId = null
          out.currentTurnUserId = null
          out.blocks = settlePendingRuntimeWorkAfterInterrupt(out.blocks ?? s.blocks)
          if (terminal && s.activeThreadId) {
            const w = { ...s.watchTurnCompletion }
            delete w[s.activeThreadId]
            clearWatchedCompletionNotification(s.activeThreadId)
            out.watchTurnCompletion = w
            const u = { ...s.unreadThreadIds }
            delete u[s.activeThreadId]
            out.unreadThreadIds = u
          }
          if ((terminal || interrupted) && s.activeThreadId) {
            const liveUsageByThreadId = { ...(s.liveUsageByThreadId ?? {}) }
            delete liveUsageByThreadId[s.activeThreadId]
            out.liveUsageByThreadId = liveUsageByThreadId
          }
        }
        return out
      })
      if (terminal) {
        syncTurnCompletionPoll(set, get)
        void get().refreshThreads?.()
        void get().drainQueuedMessages?.()
        return
      }
      // Re-arm the watchdog so a stuck SSE stream doesn't leave the UI
      // permanently in the busy state.
      if (get().busy) armBusyWatchdog(set, get)
    },
    onUsage: (usage, seq, eventTurnId) => {
      if (!isCurrentStream()) return
      if (eventTurnId && !isCurrentTurn(eventTurnId)) return
      if (typeof seq === 'number') {
        // A later delta may have been applied while this exact snapshot was
        // waiting in another SSE batch. Do not reset its baseline with stale
        // usage, which would hide valid post-usage output.
        if (seq <= appliedUsageDeltaSeqFloor) return
        // Exact usage supersedes all earlier estimates, including deltas
        // whose dispatch may still be awaiting another runtime event.
        appliedUsageDeltaSeqFloor = Math.max(appliedUsageDeltaSeqFloor, seq)
      }
      set((s) => {
        const threadId = s.activeThreadId
        const turnId = s.currentTurnId
        return {
          usageRefreshKey: s.usageRefreshKey + 1,
          ...(threadId && turnId
            ? {
                liveUsageByThreadId: {
                  ...(s.liveUsageByThreadId ?? {}),
                  [threadId]: applyExactLiveUsage(s.liveUsageByThreadId?.[threadId], turnId, usage, seq)
                }
              }
            : {})
        }
      })
    },
    onUsageDelta: (characters, seq, eventTurnId) => {
      if (!isCurrentStream()) return
      if (eventTurnId && !isCurrentTurn(eventTurnId)) return
      if (typeof seq === 'number') {
        if (seq <= appliedUsageDeltaSeqFloor) return
        appliedUsageDeltaSeqFloor = seq
      }
      set((s) => {
        const threadId = s.activeThreadId
        const turnId = eventTurnId?.trim() || s.currentTurnId?.trim()
        if (!threadId || !turnId) return {}
        return {
          liveUsageByThreadId: {
            ...(s.liveUsageByThreadId ?? {}),
            [threadId]: applyLiveUsageCharacters(
              s.liveUsageByThreadId?.[threadId],
              turnId,
              characters
            )
          }
        }
      })
    }
  }
}
