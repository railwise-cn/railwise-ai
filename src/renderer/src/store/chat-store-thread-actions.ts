import type { AgentProvider, NormalizedThread, ReviewTarget, ThreadEventSink } from '../agent/types'
import { getProvider } from '../agent/registry'
import { rendererRuntimeClient } from '../agent/runtime-client'
import i18n from '../i18n'
import { applyTheme, applyUiFontScale } from '../lib/apply-theme'
import { formatWorkspacePickerError } from '../lib/format-workspace-picker-error'
import { formatRuntimeError, getRuntimeErrorCode } from '../lib/format-runtime-error'
import { foregroundTaskArtifactPreview } from '../lib/use-task-artifact-preview'
import { taskProgressReason } from '@shared/task-presentation'
import { redactRuntimeText } from '../components/chat/conversation-visibility'
import { refreshTaskState } from './task-live-store'
import {
  deriveThreadTitleFromPrompt,
  getDefaultThreadTitle,
  shouldAutoTitleThread
} from '../lib/thread-title'
import { filterThreadsForSidebar } from '../lib/thread-sidebar-visibility'
import {
  enrichThreadsWithForkInfo,
  forgetThreadFork,
  hydrateThreadForkRegistry,
  markThreadFork,
  readThreadForkRegistry,
  saveThreadForkRegistry
} from '../lib/thread-fork-registry'
import { workspaceLabelFromPath } from '../lib/workspace-label'
import { isInternalTemporaryWorkspace, normalizeWorkspaceRoot } from '../lib/workspace-path'
import {
  buildClawRuntimePrompt,
  buildCodeRuntimePrompt,
  getActiveAgentApiKey,
  getModelProviderProfile,
  resolveManagedRuntimeSettings
} from '@shared/app-settings'
import type { ChatState, ChatStoreGet, ChatStoreSet } from './chat-store-types'
import {
  activeClawChannel,
  compactCodeWorkspaceRoots,
  forgetCodeWorkspaceRoot,
  hydrateBlockModelLabels,
  isClawThread,
  optimisticUserModelLabel,
  readCodeWorkspaceRoots,
  readStoredComposerModel,
  rememberCodeWorkspaceRoots,
  rememberTurnModel
} from './chat-store-helpers'
import {
  clearedThreadSelection,
  collectAssistantTextForTurn,
  findLatestUserBlockId,
  findReusableEmptyThreadId,
  hasPendingHumanControl,
  hasPendingRuntimeWork,
  reconcileOptimisticUserBlock,
  threadSnapshotLooksRunning,
  threadBelongsToWorkspace
} from './chat-store-runtime-helpers'
import {
  WRITE_ASSISTANT_THREAD_TITLE,
  activeWriteThreadForWorkspace,
  forgetWriteThread,
  hydrateWriteThreadRegistry,
  isWriteThreadId,
  markWriteThread,
  pruneWriteThreadRegistry,
  readWriteThreadRegistry,
  saveWriteThreadRegistry,
  writeThreadBelongsToWorkspace,
  writeWorkspaceForThreadId
} from '../write/write-thread-registry'
import {
  KNOWLEDGE_ASSISTANT_THREAD_PREFIX,
  markKnowledgeAssistantThread,
  promoteKnowledgeAssistantThread,
  readKnowledgeThreadRegistry,
  stripKnowledgeThreadPrefix
} from '../knowledge/knowledge-thread-registry'
import {
  clearBusyWatchdog,
  resetBusyRecoveryAttempts,
  scheduleStartupRuntimeProbe,
  stopTurnCompletionPoll
} from './chat-store-schedulers'
import {
  armBusyWatchdog,
  buildFollowupMessageFromUserInput,
  buildThreadEventSink,
  clearWatchedCompletionNotification,
  finalizeTurnTiming,
  flushLiveBlocks,
  forkedMessageCount,
  forkedTurnCount,
  isCodeThread,
  latestThread,
  looksLikeActiveTurnError,
  readActiveWriteWorkspace,
  readWriteWorkspaceRoots,
  rememberPendingClawFeishuMirror,
  runtimeErrorDetail,
  runtimeStreamRecoveringMessage,
  settingsSectionForError,
  shouldOpenSettingsForError,
  syncTurnCompletionPoll,
  watchTurnCompletionNotification
} from './chat-store-runtime'
import { terminalReasonForTurnSnapshot } from './terminal-notification-projection'
import { hasImageAttachment, resolveAttachmentAwareModel } from '../lib/attachment-aware-model'
import {
  getPreferredEngineeringThreadId,
  isLegacyMismatchedEngineeringThread,
  setPreferredEngineeringThreadId
} from '../components/engineering/engineering-project-navigation'

type SseAbortRef = { current: AbortController | null }

type StoreActionContext = {
  set: ChatStoreSet
  get: ChatStoreGet
  sseAbortRef: SseAbortRef
}

let drainingQueuedMessages = false
let sseSubscriptionGeneration = 0

function abortActiveSse(sseAbortRef: SseAbortRef): number {
  sseSubscriptionGeneration += 1
  sseAbortRef.current?.abort()
  sseAbortRef.current = null
  return sseSubscriptionGeneration
}

function attachSseSubscription(sseAbortRef: SseAbortRef, generation: number): AbortController | null {
  if (generation !== sseSubscriptionGeneration) return null
  sseAbortRef.current?.abort()
  const ac = new AbortController()
  sseAbortRef.current = ac
  return ac
}

function engineeringThreadContentScore(thread: NormalizedThread): number {
  if (typeof thread.messageCount !== 'number') return 1
  return thread.messageCount > 0 ? 2 : 0
}

function pickEngineeringThreadCandidate(
  threads: NormalizedThread[]
): NormalizedThread | undefined {
  return [...threads].sort((left, right) => {
    const score = engineeringThreadContentScore(right) - engineeringThreadContentScore(left)
    if (score !== 0) return score
    const updated = Date.parse(right.updatedAt) - Date.parse(left.updatedAt)
    return Number.isNaN(updated) || updated === 0
      ? right.id.localeCompare(left.id)
      : updated
  })[0]
}

function subscribeThreadEventsWithRecovery(
  provider: AgentProvider,
  threadId: string,
  sinceSeq: number,
  sink: ThreadEventSink,
  signal: AbortSignal,
  get: ChatStoreGet
): void {
  void provider.subscribeThreadEvents(threadId, sinceSeq, sink, signal)
    .catch(() => undefined)
    .then(() => {
      if (signal.aborted) return
      const state = get()
      if (state.activeThreadId !== threadId || !state.busy) return
      void state.recoverActiveTurn()
    })
}

export function createThreadActions(
  { set, get, sseAbortRef }: StoreActionContext
): Pick<ChatState, 'createThread' | 'ensureEngineeringThread' | 'createEngineeringProjectThread' | 'createKnowledgeThread' | 'promoteKnowledgeThreadToChat' | 'recoverActiveTurn' | 'selectThread' | 'drainQueuedMessages' | 'removeQueuedMessage' | 'sendMessage' | 'reviewActiveThread'> {
  return {
  createThread: async (options = {}) => {
    if (get().runtimeConnection !== 'ready') {
      set({ error: i18n.t('common:runtimeActionNeedsConnection') })
      return
    }
    try {
      const p = getProvider()
      const settings = await rendererRuntimeClient.getSettings()
      const activeThread = get().activeThreadId
        ? get().threads.find((thread) => thread.id === get().activeThreadId)
        : null
      const workspaceRoot =
        normalizeWorkspaceRoot(options.workspaceRoot) ||
        (activeThread && !isInternalTemporaryWorkspace(activeThread.workspace)
          ? normalizeWorkspaceRoot(activeThread.workspace)
          : '') ||
        normalizeWorkspaceRoot(settings.workspaceRoot)
      if (!workspaceRoot) {
        await get().chooseWorkspace({ createThreadAfter: true })
        return
      }
      const codeWorkspaceRoots = rememberCodeWorkspaceRoots(get().codeWorkspaceRoots, [workspaceRoot])
      set({ codeWorkspaceRoots })
      const reusableThreadId = options.forceNew
        ? null
        : await findReusableEmptyThreadId(
            get(),
            p,
            workspaceRoot,
            (thread) => isCodeThread(thread, get().clawChannels)
          )
      if (reusableThreadId) {
        if (get().activeThreadId !== reusableThreadId) {
          await get().selectThread(reusableThreadId)
        } else {
          set({ error: null })
        }
        return
      }
      const t = await p.createThread({
        workspace: workspaceRoot,
        title: getDefaultThreadTitle(),
        mode: 'agent'
      })
      // Register + activate optimistically before refreshing. A freshly created
      // WorkWise Runtime thread may not be listed until the first message is written.
      // Setting it active first lets refreshThreads preserve it in the sidebar.
      set((s) => ({
        activeThreadId: t.id,
        codeWorkspaceRoots: rememberCodeWorkspaceRoots(s.codeWorkspaceRoots, [workspaceRoot, t.workspace]),
        threads: s.threads.some((thread) => thread.id === t.id) ? s.threads : [t, ...s.threads]
      }))
      await get().selectThread(t.id)
      await get().refreshThreads()
    } catch (e) {
      set({
        error: formatRuntimeError(e),
        ...(shouldOpenSettingsForError(e)
          ? { route: 'settings' as const, settingsSection: settingsSectionForError(e) }
          : {})
      })
    }
  },

  createEngineeringProjectThread: async (projectId, workspaceRoot, title) => {
    const normalizedProjectId = projectId.trim()
    if (!normalizedProjectId) return null
    if (get().runtimeConnection !== 'ready') {
      set({ error: i18n.t('common:runtimeActionNeedsConnection') })
      return null
    }
    try {
      const current = get()
      const targetWorkspace = normalizeWorkspaceRoot(workspaceRoot) || normalizeWorkspaceRoot(current.workspaceRoot)
      const provider = getProvider()
      const created = await provider.createThread({
        workspace: targetWorkspace || undefined,
        title: title?.trim() || 'Survey AI 会话',
        mode: 'agent',
        domain: 'engineering',
        projectId: normalizedProjectId,
        forceNew: true
      })
      setPreferredEngineeringThreadId(normalizedProjectId, created.id)
      set((state) => ({
        route: 'engineering',
        activeThreadId: created.id,
        threads: state.threads.some((thread) => thread.id === created.id)
          ? state.threads
          : [created, ...state.threads]
      }))
      await get().selectThread(created.id)
      await get().refreshThreads()
      return created.id
    } catch (error) {
      set({ error: formatRuntimeError(error) })
      return null
    }
  },

  ensureEngineeringThread: async (projectId, workspaceRoot, title, options) => {
    const normalizedProjectId = projectId.trim()
    if (!normalizedProjectId) return null
    if (get().runtimeConnection !== 'ready') {
      set({ error: i18n.t('common:runtimeActionNeedsConnection') })
      return null
    }
    try {
      const current = get()
      const targetWorkspace = normalizeWorkspaceRoot(workspaceRoot) || normalizeWorkspaceRoot(current.workspaceRoot)
      const matchesProject = (thread: NormalizedThread): boolean =>
        thread.domain === 'engineering' &&
        thread.projectId === normalizedProjectId &&
        thread.archived !== true &&
        (!targetWorkspace || normalizeWorkspaceRoot(thread.workspace) === targetWorkspace)

      const preferredId = options?.preferredThreadId?.trim() || getPreferredEngineeringThreadId(normalizedProjectId)
      const inMemoryCandidates = current.threads.filter(matchesProject)

      // Helper to decide if a candidate should be superseded by a fresh clean project thread
      const shouldRotateLegacyThread = (candidate: NormalizedThread, allCandidates: NormalizedThread[]): boolean => {
        if (!options?.freshAfterIso || !options?.projectName) return false
        const freshMs = Date.parse(options.freshAfterIso)
        if (!Number.isFinite(freshMs)) return false
        const hasFreshThread = allCandidates.some((t) => {
          const ms = Date.parse(t.updatedAt)
          return Number.isFinite(ms) && ms >= freshMs
        })
        if (hasFreshThread) return false
        return isLegacyMismatchedEngineeringThread(candidate, options.projectName, options.freshAfterIso)
      }

      if (inMemoryCandidates.length > 0) {
        const preferred = preferredId ? inMemoryCandidates.find((t) => t.id === preferredId) : undefined
        const currentActive = current.activeThreadId
          ? inMemoryCandidates.find((t) => t.id === current.activeThreadId)
          : undefined
        const picked = preferred ?? currentActive ?? pickEngineeringThreadCandidate(inMemoryCandidates)
        if (picked) {
          if (!preferred && shouldRotateLegacyThread(picked, inMemoryCandidates)) {
            return await get().createEngineeringProjectThread(normalizedProjectId, targetWorkspace, title)
          }
          set({ route: 'engineering' })
          if (current.activeThreadId !== picked.id) await get().selectThread(picked.id)
          return picked.id
        }
      }

      const provider = getProvider()
      const remote = (await provider.listThreads({
        domain: 'engineering',
        projectId: normalizedProjectId,
        includeArchived: true,
        limit: 50
      })).filter(matchesProject)

      if (remote.length > 0) {
        set((state) => {
          const existingIds = new Set(state.threads.map((thread) => thread.id))
          const missing = remote.filter((thread) => !existingIds.has(thread.id))
          return missing.length ? { route: 'engineering', threads: [...missing, ...state.threads] } : { route: 'engineering' }
        })
        const preferred = preferredId ? remote.find((t) => t.id === preferredId) : undefined
        const picked = preferred ?? pickEngineeringThreadCandidate(remote)
        if (picked) {
          if (!preferred && shouldRotateLegacyThread(picked, remote)) {
            return await get().createEngineeringProjectThread(normalizedProjectId, targetWorkspace, title)
          }
          if (get().activeThreadId !== picked.id) await get().selectThread(picked.id)
          return picked.id
        }
      }

      const created = await provider.createThread({
        workspace: targetWorkspace || undefined,
        title: title?.trim() || 'Survey AI 会话',
        mode: 'agent',
        domain: 'engineering',
        projectId: normalizedProjectId
      })
      setPreferredEngineeringThreadId(normalizedProjectId, created.id)
      set((state) => ({
        route: 'engineering',
        activeThreadId: created.id,
        threads: state.threads.some((thread) => thread.id === created.id)
          ? state.threads
          : [created, ...state.threads]
      }))
      await get().selectThread(created.id)
      await get().refreshThreads()
      return created.id
    } catch (error) {
      set({ error: formatRuntimeError(error) })
      return null
    }
  },

  createKnowledgeThread: async (title, sourceMeta) => {
    if (get().runtimeConnection !== 'ready') {
      set({ error: i18n.t('common:runtimeActionNeedsConnection') })
      return null
    }
    try {
      const current = get()
      const settings = await rendererRuntimeClient.getSettings().catch(() => null)
      const targetWorkspace =
        normalizeWorkspaceRoot(current.workspaceRoot) ||
        normalizeWorkspaceRoot(settings?.workspaceRoot)
      const provider = getProvider()
      const cleanLabel = stripKnowledgeThreadPrefix(title?.trim() || sourceMeta?.sourceTitle?.trim() || '临时问答')
      const fullTitle = `${KNOWLEDGE_ASSISTANT_THREAD_PREFIX}${cleanLabel.slice(0, 48)}`
      const created = await provider.createThread({
        workspace: targetWorkspace || undefined,
        title: fullTitle,
        mode: 'agent',
        forceNew: true
      })
      markKnowledgeAssistantThread({
        threadId: created.id,
        title: cleanLabel.slice(0, 60),
        sourceTitle: sourceMeta?.sourceTitle,
        sourceUrl: sourceMeta?.sourceUrl
      })
      set((state) => ({
        activeThreadId: created.id,
        threads: state.threads.some((thread) => thread.id === created.id)
          ? state.threads
          : [created, ...state.threads]
      }))
      await get().selectThread(created.id)
      await get().refreshThreads()
      return created.id
    } catch (error) {
      set({ error: formatRuntimeError(error) })
      return null
    }
  },

  promoteKnowledgeThreadToChat: async (threadId) => {
    const id = threadId.trim()
    if (!id) return false
    const registry = readKnowledgeThreadRegistry()
    const record = registry.threads[id]
    promoteKnowledgeAssistantThread(id)
    try {
      const thread = get().threads.find((item) => item.id === id)
      const baseTitle = stripKnowledgeThreadPrefix(thread?.title || record?.title || '知识问答')
      const nextTitle = `[知识库] ${baseTitle || '知识问答'}`
      await get().renameThread(id, nextTitle)
      await get().refreshThreads()
      return true
    } catch {
      return true
    }
  },

  recoverActiveTurn: async () => {
    const state = get()
    if (!state.activeThreadId) return false
    const { activeThreadId } = state
    const p = getProvider()
    const sseGen = abortActiveSse(sseAbortRef)
    clearBusyWatchdog()
    set({ error: runtimeStreamRecoveringMessage() })
    try {
      const {
        blocks: rawBlocks,
        latestSeq,
        threadStatus,
        latestTurnId,
        latestTurnStatus,
        latestTurnError,
        latestUserMessageId,
        turnDurationByUserId = {},
        goal,
        todos
      } = await p.getThreadDetail(activeThreadId)
      const blocks = hydrateBlockModelLabels(activeThreadId, rawBlocks)
      const busy = threadSnapshotLooksRunning(blocks, threadStatus)
      const recoveredTerminalTurn = !busy &&
        Boolean(latestTurnId) &&
        latestTurnId === state.currentTurnId &&
        ['completed', 'failed', 'aborted', 'cancelled', 'canceled', 'blocked', 'max_tokens', 'error']
          .includes(latestTurnStatus?.trim().toLowerCase() ?? '')
      const currentTurnUserId = busy || recoveredTerminalTurn
        ? state.currentTurnUserId ?? latestUserMessageId ?? findLatestUserBlockId(blocks)
        : null
      const currentTurnId = busy || recoveredTerminalTurn
        ? state.currentTurnId ?? latestTurnId ?? null
        : null

      const waitingForHuman = hasPendingHumanControl(blocks)
      if (sseGen !== sseSubscriptionGeneration) return get().busy
      set((s) => ({
        activeThreadId,
        activeThreadGoal: goal ?? null,
        activeThreadTodos: todos ?? null,
        blocks,
        lastSeq: latestSeq,
        lastAppliedDeltaSeq: latestSeq,
        liveReasoning: '',
        liveAssistant: '',
        error: busy && !waitingForHuman ? runtimeStreamRecoveringMessage() : null,
        busy,
        currentTurnId,
        currentTurnUserId,
        turnDurationByUserId,
        queuedMessages: s.queuedMessages
      }))

      const ac = attachSseSubscription(sseAbortRef, sseGen)
      if (!ac) return get().busy
      const sink = buildThreadEventSink(set, get, { threadId: activeThreadId, signal: ac.signal, sinceSeq: latestSeq })
      if (recoveredTerminalTurn && latestTurnId) {
        const reason = terminalReasonForTurnSnapshot(latestTurnStatus, latestTurnError)
        if (reason === 'completed' || reason === 'aborted') {
          sink.onTurnComplete({ reason, threadId: activeThreadId, turnId: latestTurnId })
        } else {
          sink.onError(new Error(latestTurnError?.trim() || 'RailWise AI Runtime turn failed'), {
            terminal: true,
            terminalReason: reason,
            threadId: activeThreadId,
            turnId: latestTurnId
          })
        }
      }
      subscribeThreadEventsWithRecovery(p, activeThreadId, latestSeq, sink, ac.signal, get)
      if (busy) {
        if (!waitingForHuman) armBusyWatchdog(set, get)
      } else {
        resetBusyRecoveryAttempts()
        if (get().queuedMessages.length > 0) {
          void get().drainQueuedMessages()
        }
      }
      return busy
    } catch (e) {
      set({
        error: formatRuntimeError(e),
        ...(shouldOpenSettingsForError(e)
          ? { route: 'settings' as const, settingsSection: settingsSectionForError(e) }
          : {})
      })
      if (state.busy) armBusyWatchdog(set, get)
      return state.busy
    }
  },

  selectThread: async (id) => {
    if (get().runtimeConnection !== 'ready') {
      set({ error: i18n.t('common:runtimeActionNeedsConnection') })
      return
    }
    const prevId = get().activeThreadId
    const prevBusy = get().busy
    let nextWatch = { ...get().watchTurnCompletion }
    delete nextWatch[id]
    clearWatchedCompletionNotification(id)
    if (prevId && prevId !== id && prevBusy) {
      nextWatch[prevId] = true
      watchTurnCompletionNotification(prevId)
    }
    const nextUnread = { ...get().unreadThreadIds }
    delete nextUnread[id]

    const sseGen = abortActiveSse(sseAbortRef)
    const p = getProvider()
    try {
      resetBusyRecoveryAttempts()
      clearBusyWatchdog()
      const {
        blocks: rawBlocks,
        latestSeq,
        threadStatus,
        latestTurnId,
        latestUserMessageId,
        turnDurationByUserId = {},
        usage: threadUsage,
        goal,
        todos
      } = await p.getThreadDetail(id)
      const blocks = hydrateBlockModelLabels(id, rawBlocks)
      const busy = threadSnapshotLooksRunning(blocks, threadStatus)
      const currentTurnUserId = busy
        ? latestUserMessageId ?? findLatestUserBlockId(blocks)
        : null
      if (sseGen !== sseSubscriptionGeneration) return
      set({
        watchTurnCompletion: nextWatch,
        unreadThreadIds: nextUnread,
        activeThreadId: id,
        activeThreadGoal: goal ?? null,
        activeThreadTodos: todos ?? null,
        blocks,
        lastSeq: latestSeq,
        lastAppliedDeltaSeq: latestSeq,
        liveReasoning: '',
        liveAssistant: '',
        error: null,
        busy,
        currentTurnId: busy ? latestTurnId ?? null : null,
        currentTurnUserId,
        turnStartedAtByUserId: {},
        turnDurationByUserId,
        turnReasoningFirstAtByUserId: {},
        turnReasoningLastAtByUserId: {},
        inspectorSelectedId: null,
        queuedMessages: []
      })
      syncTurnCompletionPoll(set, get)
      const ac = attachSseSubscription(sseAbortRef, sseGen)
      if (!ac) return
      const sink = buildThreadEventSink(set, get, { threadId: id, signal: ac.signal, sinceSeq: latestSeq })
      subscribeThreadEventsWithRecovery(p, id, latestSeq, sink, ac.signal, get)
      if (busy && !hasPendingHumanControl(blocks)) armBusyWatchdog(set, get)
    } catch (e) {
      set({
        error: formatRuntimeError(e),
        ...(shouldOpenSettingsForError(e)
          ? { route: 'settings' as const, settingsSection: settingsSectionForError(e) }
          : {})
      })
    }
  },

  drainQueuedMessages: async () => {
    if (drainingQueuedMessages) return
    drainingQueuedMessages = true
    try {
      while (true) {
        const state = get()
        const queuedMessages = state.queuedMessages.filter((message) => !message.guiPlan)
        if (queuedMessages.length !== state.queuedMessages.length) {
          set({ queuedMessages })
        }
        const next = queuedMessages[0]
        if (!next || state.busy) return
        const started = await get().sendMessage(next.text, next.mode, { queued: next })
        if (!started) return
      }
    } finally {
      drainingQueuedMessages = false
    }
  },

  removeQueuedMessage: (id) =>
    set((s) => ({
      queuedMessages: s.queuedMessages.filter((message) => message.id !== id)
    })),

  sendMessage: async (text, mode, overrides) => {
    const trimmedText = text.trim()
    if (!trimmedText) return false
    if (get().runtimeConnection !== 'ready') {
      set({ error: i18n.t('common:runtimeActionNeedsConnection') })
      return false
    }
    const p = getProvider()
    if (get().route === 'write') {
      const alreadyBoundWriteThread =
        Boolean(overrides?.threadId) && overrides?.threadId === get().activeThreadId
      if (!alreadyBoundWriteThread) {
        const writeThreadId = await get().ensureWriteThreadForWorkspace()
        if (!writeThreadId) return false
      }
    }
    const queued = overrides?.queued
    const messageAttachments =
      queued?.attachments ??
      overrides?.attachments?.filter((attachment) => attachment.id.trim().length > 0) ??
      []
    const clawModel = activeClawChannel(get())?.model
    const requestedModel =
      queued?.model ??
      overrides?.model?.trim() ??
      (get().route === 'claw' && clawModel ? clawModel : get().composerModel.trim())
    const autoModeAvailable =
      !requestedModel &&
      !queued &&
      overrides?.model === undefined &&
      get().route !== 'claw' &&
      Array.isArray(get().composerPickList) &&
      get().composerPickList.includes('auto')
    let composerModel = autoModeAvailable ? 'auto' : requestedModel
    let providerId = queued ? queued.providerId : overrides?.providerId ?? (overrides?.model !== undefined || get().route === 'claw' ? undefined : get().composerProviderId)
    if (!queued && !providerId) {
      try {
        providerId = resolveManagedRuntimeSettings(await rendererRuntimeClient.getSettings()).providerId
      } catch (error) {
        set({ error: formatRuntimeError(error) })
        return false
      }
    }
    const attachmentRoutingModel = requestedModel || 'auto'
    if (attachmentRoutingModel === 'auto' && hasImageAttachment(messageAttachments)) {
      try {
        const settings = await rendererRuntimeClient.getSettings()
        const runtime = resolveManagedRuntimeSettings(settings)
        const provider = providerId ? settings.provider.providers.find(item => item.id === providerId) : getModelProviderProfile(settings, runtime.providerId)
        if (!provider) throw new Error(`model_provider_unavailable: ${providerId}`)
        const decision = resolveAttachmentAwareModel({
          selectedModel: attachmentRoutingModel,
          attachments: messageAttachments,
          activeProvider: { ...provider, baseUrl: providerId ? provider.baseUrl : runtime.baseUrl },
          modelGroups: get().composerModelGroups
        })
        if (!decision.ok) {
          set({
            error: i18n.t('common:composerVisionModelUnavailable', {
              provider: provider.name,
              model: decision.model
            })
          })
          return false
        }
        composerModel = decision.model
        providerId ??= provider.id
      } catch (error) {
        set({ error: formatRuntimeError(error) })
        return false
      }
    }
    let coordinatedTurn: {threadId:string;turnId:string;userMessageItemId?:string}|undefined
    const capabilityReferences = queued?.capabilityReferences ?? overrides?.capabilityReferences ?? []
    const skillSelections = queued?.skillSelections ?? overrides?.skillSelections ?? []
    const canCoordinate = !queued?.guiPlan && !overrides?.guiPlan && !overrides?.guiDesign && ['chat', 'write'].includes(get().route) && typeof window !== 'undefined' && typeof window.workwise?.coordinateTaskCommand === 'function'
    const commandAttachmentIds = queued?.attachmentIds ?? overrides?.attachmentIds?.filter(id => id.trim()) ?? messageAttachments.map(item => item.id)
    const commandReferences = queued?.workspaceReferences ?? overrides?.workspaceReferences
    const commandDisplayText = queued?.displayText ?? overrides?.displayText ?? trimmedText
    const commandReasoning = queued?.reasoningEffort ?? overrides?.reasoningEffort
    const coordinate = async (threadId:string,prompt:string,appendUser=true,optimisticUserId?:string):Promise<boolean> => {
      const result = await window.workwise.coordinateTaskCommand({
        threadId, intent: 'auto', idempotencyKey: queued ? `queued:${threadId}:${queued.id}` : crypto.randomUUID(),
        request: {
          prompt, displayText: commandDisplayText, mode: queued?.mode ?? mode ?? 'agent',
          ...(composerModel ? { model: composerModel } : {}),
          ...(providerId ? { providerId } : {}),
          ...(commandReasoning ? { reasoningEffort: commandReasoning } : {}),
          ...(commandAttachmentIds.length ? { attachmentIds: commandAttachmentIds } : {}),
          ...(commandReferences?.length ? { workspaceReferences: commandReferences } : {}),
          ...(capabilityReferences.length ? { capabilityReferences } : {})
        }
      })
      if(result.kind==='chat_started'){coordinatedTurn=result.turn;return false}
      if (result.kind === 'snapshot' || result.kind === 'task_started' || result.kind === 'task_updated' || result.kind === 'input_queued' || result.kind === 'capability_required') {
        void refreshTaskState().catch(() => undefined)
      }
      if (result.kind === 'task_started' && result.task && result.turn?.turnId) {
        foregroundTaskArtifactPreview(threadId, result.task.id)
        if (result.turn.threadId === threadId) {
          coordinatedTurn = result.turn
          return false
        }
      }
      const formatSnapshotReplyText = (): string => {
        if (result.kind !== 'snapshot') return ''
        const snapTask = result.task
        if (!snapTask) return i18n.t('common:taskCommandNoTask')
        const isContinueDirective = /^(?:(?:请|先|现在|帮我|麻烦)\s*)?(?:继续|恢复|接着|重试|resume|continue|retry)/i.test(trimmedText)
        if (isContinueDirective && snapTask.status === 'waiting_approval') {
          return i18n.t('common:taskSnapshotWaitingApprovalHint')
        }
        if (isContinueDirective && snapTask.status === 'waiting_user') {
          return i18n.t('common:taskSnapshotWaitingUserHint')
        }
        const rawReason = taskProgressReason(snapTask, i18n.t('common:taskApprovalReviewHint'))
        const safeReason =
          rawReason && !/\n|request_host_shell|SHA256|[a-f0-9]{48,}|(?:^|\s)\{/i.test(rawReason)
            ? redactRuntimeText(rawReason)
            : snapTask.status === 'waiting_approval'
              ? i18n.t('common:taskApprovalReviewHint')
              : undefined
        return `${snapTask.goal}\n${i18n.t(`common:taskRunStatus_${snapTask.status}`)}${safeReason ? `\n${safeReason}` : ''}`
      }
      const localText =
        result.kind === 'snapshot'
          ? formatSnapshotReplyText()
          : result.kind === 'task_updated'
            ? i18n.t(`common:taskRunStatus_${result.task.status}`)
            : result.kind === 'input_queued'
              ? i18n.t('common:taskCommandQueued')
              : result.kind === 'task_started'
                ? i18n.t('common:taskCommandStarted')
                : ('message' in result ? result.message : i18n.t('common:taskCommandStarted'))
      set(state=>{
        const userId=result.receipt?.userMessageItemId??`task-command-user-${crypto.randomUUID()}`
        const resultId=result.receipt?.resultMessageItemId??`task-command-result-${crypto.randomUUID()}`
        const optimistic=optimisticUserId?state.blocks.find(block=>block.id===optimisticUserId):undefined
        const blocks=state.blocks.filter(block=>block.id!==userId&&block.id!==resultId&&block.id!==optimisticUserId)
        const userBlock = optimistic ? { ...optimistic, id: userId } : {
          kind: 'user' as const, id: userId, text: commandDisplayText, createdAt: new Date().toISOString(),
          ...(commandAttachmentIds.length ? { meta: { attachmentIds: commandAttachmentIds, attachments: messageAttachments } } : {})
        }
        const resultBlock = {
          kind: 'assistant' as const, id: resultId, text: localText, createdAt: new Date().toISOString(),
          ...(result.intentCard ? { intentCard: result.intentCard } : {}),
          ...(result.kind === 'capability_required' && result.task ? {
            capabilityCard: { threadId, taskId: result.task.id, attentionId: result.attentionId, prompt, capability: result.capability }
          } : {})
        }
        return {
          ...(queued ? { queuedMessages: state.queuedMessages.filter(message => message.id !== queued.id) } : {}),
          blocks: [...blocks, ...(appendUser || optimistic || result.receipt ? [userBlock] : []), resultBlock],
          error: null
        }
      })
      return true
    }
    let sseGenForSend: number | null = null
    let seqBeforeCoordinate: number | null = null
    let hadActiveSseBeforeCoordinate = false
    const reattachIdleSseIfNeeded = (threadId: string, gen: number | null): void => {
      if (gen === null || !hadActiveSseBeforeCoordinate || typeof p.subscribeThreadEvents !== 'function') return
      const ac = attachSseSubscription(sseAbortRef, gen)
      if (!ac) return
      const sinceSeq = get().lastSeq
      const sink = buildThreadEventSink(set, get, { threadId, signal: ac.signal, sinceSeq })
      subscribeThreadEventsWithRecovery(p, threadId, sinceSeq, sink, ac.signal, get)
    }
    if(canCoordinate && get().activeThreadId){
      const coordThreadId = get().activeThreadId!
      const idleBeforeCoordinate = !get().busy && !get().blocks.some(hasPendingRuntimeWork)
      try {
        const settings=await rendererRuntimeClient.getSettings()
        const runtimePrompt=get().threads.find(thread=>thread.id===coordThreadId)?.domain==='engineering'?trimmedText:buildCodeRuntimePrompt(settings,trimmedText)
        // Abort any idle SSE stream BEFORE coordinate() starts a new turn so
        // early deltas cannot stream into the old sink and race with the new
        // turn's reset & fresh subscription.
        if (idleBeforeCoordinate) {
          seqBeforeCoordinate = get().lastSeq
          hadActiveSseBeforeCoordinate = sseAbortRef.current !== null
          sseGenForSend = abortActiveSse(sseAbortRef)
        }
        if(await coordinate(coordThreadId,runtimePrompt)){
          reattachIdleSseIfNeeded(coordThreadId, sseGenForSend)
          return true
        }
      } catch(error) {
        reattachIdleSseIfNeeded(coordThreadId, sseGenForSend)
        set({error:formatRuntimeError(error)})
        return false
      }
    }
    const hasPendingActiveTurn = get().blocks.some(hasPendingRuntimeWork)
    if (!coordinatedTurn && (get().busy || hasPendingActiveTurn)) {
      if (overrides?.guiPlan || overrides?.guiDesign) {
        set({ error: i18n.t('common:composerQueuePlaceholder') })
        return false
      }
      const now = Date.now()
      const activeThreadId = get().activeThreadId
      const threadSnap = activeThreadId
        ? get().threads.find((thread) => thread.id === activeThreadId)
        : undefined
      const userModelChip =
        overrides?.modelLabel ?? optimisticUserModelLabel(composerModel, threadSnap?.model)
      const displayText = overrides?.displayText?.trim()
      const reasoningEffort = overrides?.reasoningEffort?.trim()
      const attachmentIds = overrides?.attachmentIds?.filter((id) => id.trim().length > 0)
      const attachments = overrides?.attachments?.filter((attachment) => attachment.id.trim().length > 0)
      const workspaceReferences = overrides?.workspaceReferences?.filter((reference) => reference.path.trim())
      set((s) => ({
        queuedMessages: [
          ...s.queuedMessages,
          {
            id: `q-${now}-${s.queuedMessages.length}`,
            text: trimmedText,
            ...(displayText ? { displayText } : {}),
            ...(mode ? { mode } : {}),
            ...(composerModel ? { model: composerModel } : {}),
            ...(providerId ? { providerId } : {}),
            ...(userModelChip ? { modelLabel: userModelChip } : {}),
            ...(reasoningEffort ? { reasoningEffort } : {}),
            ...(overrides?.guiPlan ? { guiPlan: overrides.guiPlan } : {}),
            ...(attachmentIds?.length ? { attachmentIds } : {}),
            ...(attachments?.length ? { attachments } : {}),
            ...(workspaceReferences?.length ? { workspaceReferences } : {}),
            ...(capabilityReferences.length ? { capabilityReferences } : {}),
            ...(skillSelections.length ? { skillSelections } : {})
          }
        ],
        error: null
      }))
      // UI/runtime can briefly drift (busy=false while runtime still has an active turn).
      // Kick recovery so queued input drains as soon as the in-flight turn settles.
      if (!get().busy && hasPendingActiveTurn) {
        void get().recoverActiveTurn()
      }
      return true
    }
    const now = Date.now()
    const userBlockId = queued?.id ?? `u-${now}`
    const attachmentIds =
      queued?.attachmentIds ??
      overrides?.attachmentIds?.filter((id) => id.trim().length > 0) ??
      []
    const attachments = messageAttachments
    const workspaceReferences =
      queued?.workspaceReferences ??
      overrides?.workspaceReferences?.filter((reference) => reference.path.trim()) ??
      []
    let activeThreadId = get().activeThreadId
    const displayText = queued?.displayText ?? overrides?.displayText?.trim() ?? trimmedText
    const userDisplayText = displayText !== trimmedText ? displayText : undefined
    const generatedTitle = deriveThreadTitleFromPrompt(displayText)
    const shouldAutoRenameForRoute = get().route === 'chat'
    const activeThread = activeThreadId
      ? get().threads.find((thread) => thread.id === activeThreadId) ?? null
      : null
    let shouldRenameThreadAfterSend =
      shouldAutoRenameForRoute &&
      !!activeThreadId &&
      get().blocks.every((block) => block.kind !== 'user') &&
      shouldAutoTitleThread(activeThread)
    const threadSnap = get().threads.find((thread) => thread.id === activeThreadId)
    const reasoningEffort = queued?.reasoningEffort ?? overrides?.reasoningEffort?.trim()
    const userModelChip =
      queued?.modelLabel ?? overrides?.modelLabel ?? optimisticUserModelLabel(composerModel, threadSnap?.model)
    const previousBlocks = get().blocks
    const previousActiveThreadId = get().activeThreadId
    const previousLastSeq = get().lastSeq
    const previousCurrentTurnId = get().currentTurnId
    const previousCurrentTurnUserId = get().currentTurnUserId
    const previousTurnStartedAtByUserId = get().turnStartedAtByUserId
    const previousTurnDurationByUserId = get().turnDurationByUserId
    const previousTurnReasoningFirstAtByUserId = get().turnReasoningFirstAtByUserId
    const previousTurnReasoningLastAtByUserId = get().turnReasoningLastAtByUserId
    const previousQueuedMessages = get().queuedMessages
    resetBusyRecoveryAttempts()
    set((s) => ({
      busy: true,
      blocks: [
        ...s.blocks,
        {
          kind: 'user' as const,
          id: userBlockId,
          createdAt: new Date(now).toISOString(),
          text: displayText,
          ...(userModelChip ? { modelLabel: userModelChip } : {}),
          ...(userDisplayText || attachmentIds.length || attachments.length || skillSelections.length
            ? {
                meta: {
                  ...(userDisplayText ? { displayText: userDisplayText } : {}),
                  ...(attachmentIds.length ? { attachmentIds } : {}),
                  ...(attachments.length ? { attachments } : {}),
                  ...(skillSelections.length ? { skillSelections } : {})
                }
              }
            : {})
        }
      ],
      liveReasoning: '',
      liveAssistant: '',
      error: null,
      currentTurnUserId: userBlockId,
      turnStartedAtByUserId: { ...s.turnStartedAtByUserId, [userBlockId]: now },
      queuedMessages: queued ? s.queuedMessages.filter((message) => message.id !== queued.id) : s.queuedMessages
    }))
    if (!activeThreadId) {
      try {
        const settings = await rendererRuntimeClient.getSettings()
        const workspaceRoot = normalizeWorkspaceRoot(settings.workspaceRoot)
        if (!workspaceRoot) {
          set({
            blocks: previousBlocks,
            busy: false,
            currentTurnId: previousCurrentTurnId,
            currentTurnUserId: previousCurrentTurnUserId,
            turnStartedAtByUserId: previousTurnStartedAtByUserId,
            turnDurationByUserId: previousTurnDurationByUserId,
            turnReasoningFirstAtByUserId: previousTurnReasoningFirstAtByUserId,
            turnReasoningLastAtByUserId: previousTurnReasoningLastAtByUserId,
            queuedMessages: previousQueuedMessages,
            error: i18n.t('common:workspaceRequiredToCreateThread')
          })
          return false
        }
        const codeWorkspaceRoots = rememberCodeWorkspaceRoots(get().codeWorkspaceRoots, [workspaceRoot])
        set({ codeWorkspaceRoots })
        const reusableThreadId = await findReusableEmptyThreadId(
          get(),
          p,
          workspaceRoot,
          (thread) => isCodeThread(thread, get().clawChannels)
        )
        const reusableThread = reusableThreadId
          ? get().threads.find((thread) => thread.id === reusableThreadId) ?? null
          : null
        shouldRenameThreadAfterSend =
          shouldAutoRenameForRoute &&
          reusableThreadId != null && shouldAutoTitleThread(reusableThread)
        const createdThread =
          reusableThreadId == null
            ? await p.createThread({
                workspace: workspaceRoot,
                title: generatedTitle,
                mode: mode ?? 'agent'
              })
            : null
        const threadId = reusableThreadId ?? createdThread?.id ?? null
        if (!threadId) {
          throw new Error('Failed to resolve target thread id.')
        }
        activeThreadId = threadId
        set((s) => ({
          activeThreadId: threadId,
          codeWorkspaceRoots: rememberCodeWorkspaceRoots(s.codeWorkspaceRoots, [workspaceRoot, createdThread?.workspace]),
          lastSeq: 0,
          lastAppliedDeltaSeq: 0,
          inspectorSelectedId: null,
          threads:
            createdThread && !s.threads.some((thread) => thread.id === createdThread.id)
              ? [createdThread, ...s.threads]
              : s.threads
        }))
        void get().refreshThreads()
      } catch (e) {
        void window.workwise.logError('create-thread', 'Failed to create thread', {
          message: e instanceof Error ? e.message : String(e)
        }).catch(() => undefined)
        set({
          activeThreadId: previousActiveThreadId,
          blocks: previousBlocks,
          lastSeq: previousLastSeq,
          busy: false,
          currentTurnId: previousCurrentTurnId,
          currentTurnUserId: previousCurrentTurnUserId,
          turnStartedAtByUserId: previousTurnStartedAtByUserId,
          turnDurationByUserId: previousTurnDurationByUserId,
          turnReasoningFirstAtByUserId: previousTurnReasoningFirstAtByUserId,
          turnReasoningLastAtByUserId: previousTurnReasoningLastAtByUserId,
          queuedMessages: previousQueuedMessages,
          error: formatRuntimeError(e),
          ...(shouldOpenSettingsForError(e)
            ? { route: 'settings' as const, settingsSection: settingsSectionForError(e) }
            : {})
        })
        return false
      }
    }
    if (sseGenForSend === null) {
      sseGenForSend = abortActiveSse(sseAbortRef)
    }
    clearBusyWatchdog()
    try {
      const seqAtSend = seqBeforeCoordinate ?? get().lastSeq
      set({ lastAppliedDeltaSeq: seqAtSend })
      const channel = get().route === 'claw' ? activeClawChannel(get()) : null
      const settings = await rendererRuntimeClient.getSettings()
      let runtimeText: string
      if (channel) {
        runtimeText = buildClawRuntimePrompt(settings, trimmedText, { channel })
      } else if (get().threads.find((thread) => thread.id === activeThreadId)?.domain === 'engineering') {
        runtimeText = trimmedText
      } else {
        runtimeText = buildCodeRuntimePrompt(settings, trimmedText)
      }
      const runtimeDisplayText = channel ? displayText : (userDisplayText ?? trimmedText)
      if(canCoordinate && !coordinatedTurn){
        if(await coordinate(activeThreadId,runtimeText,false,userBlockId)){
          // Settle only this optimistic send. Another real Turn may have
          // arrived through SSE while the local command was being admitted.
          const settlesOptimisticSend = get().currentTurnUserId === userBlockId && get().currentTurnId === previousCurrentTurnId
          if (settlesOptimisticSend) clearBusyWatchdog()
          set(state => {
            const withoutOptimistic = (values: Record<string, number>): Record<string, number> =>
              Object.fromEntries(Object.entries(values).filter(([id]) => id !== userBlockId))
            return {
              ...(settlesOptimisticSend ? {busy:false,currentTurnId:previousCurrentTurnId,currentTurnUserId:previousCurrentTurnUserId} : {}),
              turnStartedAtByUserId:withoutOptimistic(state.turnStartedAtByUserId),
              turnDurationByUserId:withoutOptimistic(state.turnDurationByUserId),
              turnReasoningFirstAtByUserId:withoutOptimistic(state.turnReasoningFirstAtByUserId),
              turnReasoningLastAtByUserId:withoutOptimistic(state.turnReasoningLastAtByUserId)
            }
          })
          return true
        }
      }
      const { turnId, userMessageItemId } = coordinatedTurn ?? await p.sendUserMessage(activeThreadId, runtimeText, {
        mode,
        ...(composerModel ? { model: composerModel } : {}),
        ...(providerId ? { providerId } : {}),
        ...(reasoningEffort ? { reasoningEffort } : {}),
        ...(runtimeDisplayText ? { displayText: runtimeDisplayText } : {}),
        ...((queued?.guiPlan ?? overrides?.guiPlan) ? { guiPlan: queued?.guiPlan ?? overrides?.guiPlan } : {}),
        ...(overrides?.guiDesign ? { guiDesign: overrides.guiDesign } : {}),
        ...(attachmentIds.length ? { attachmentIds } : {}),
        ...(workspaceReferences.length ? { workspaceReferences } : {}),
        ...(capabilityReferences.length ? { capabilityReferences } : {})
      })
      // Mirror the composer model selection against the runtime's stable
      // user_message item id so the badge survives page refresh / thread
      // re-selection. The runtime itself doesn't persist per-turn metadata.
      if (userMessageItemId && userModelChip) {
        rememberTurnModel(activeThreadId, userMessageItemId, userModelChip)
      }
      if (userMessageItemId && userMessageItemId !== userBlockId) {
        set((s) => ({
          blocks: reconcileOptimisticUserBlock(
            s.blocks,
            userBlockId,
            userMessageItemId,
            displayText,
            userModelChip
          ),
          currentTurnUserId: s.currentTurnUserId === userBlockId ? userMessageItemId : s.currentTurnUserId,
          turnStartedAtByUserId: (() => {
            if (s.turnStartedAtByUserId[userBlockId] === undefined) return s.turnStartedAtByUserId
            const next = { ...s.turnStartedAtByUserId, [userMessageItemId]: s.turnStartedAtByUserId[userBlockId] }
            delete next[userBlockId]
            return next
          })(),
          turnDurationByUserId: (() => {
            if (s.turnDurationByUserId[userBlockId] === undefined) return s.turnDurationByUserId
            const next = { ...s.turnDurationByUserId, [userMessageItemId]: s.turnDurationByUserId[userBlockId] }
            delete next[userBlockId]
            return next
          })(),
          turnReasoningFirstAtByUserId: (() => {
            if (s.turnReasoningFirstAtByUserId[userBlockId] === undefined) return s.turnReasoningFirstAtByUserId
            const next = {
              ...s.turnReasoningFirstAtByUserId,
              [userMessageItemId]: s.turnReasoningFirstAtByUserId[userBlockId]
            }
            delete next[userBlockId]
            return next
          })(),
          turnReasoningLastAtByUserId: (() => {
            if (s.turnReasoningLastAtByUserId[userBlockId] === undefined) return s.turnReasoningLastAtByUserId
            const next = {
              ...s.turnReasoningLastAtByUserId,
              [userMessageItemId]: s.turnReasoningLastAtByUserId[userBlockId]
            }
            delete next[userBlockId]
            return next
          })()
        }))
      }
      if (channel && typeof window.workwise?.mirrorClawChannelMessage === 'function') {
        const userMirror = await window.workwise.mirrorClawChannelMessage(
          activeThreadId,
          trimmedText,
          'user',
          { turnId, requestText: trimmedText }
        )
        if (userMirror.ok) {
          rememberPendingClawFeishuMirror(turnId, {
            threadId: activeThreadId,
            userBlockId: userMessageItemId ?? userBlockId,
            userText: trimmedText
          })
        }
      }
      if (shouldRenameThreadAfterSend) {
        const renamed = await p.renameThread(activeThreadId, generatedTitle).then(() => true).catch(() => {
          /* keep message delivery successful even if auto-title update fails */
          return false
        })
        if (renamed) {
          set((s) => ({
            threads: s.threads.map((thread) =>
              thread.id === activeThreadId ? { ...thread, title: generatedTitle } : thread
            )
          }))
        }
      }
      set({ currentTurnId: turnId })
      const ac = attachSseSubscription(sseAbortRef, sseGenForSend)
      if (ac) {
        const sink = buildThreadEventSink(set, get, { threadId: activeThreadId, signal: ac.signal, sinceSeq: seqAtSend })
        subscribeThreadEventsWithRecovery(p, activeThreadId, seqAtSend, sink, ac.signal, get)
      }
      armBusyWatchdog(set, get)
      await get().refreshThreads()
      return true
    } catch (e) {
      clearBusyWatchdog()
      void window.workwise.logError('send-message', 'Failed to send message', {
        message: e instanceof Error ? e.message : String(e),
        threadId: activeThreadId
      }).catch(() => undefined)
      if (looksLikeActiveTurnError(e)) {
        set({
          blocks: previousBlocks,
          busy: false,
          currentTurnId: previousCurrentTurnId,
          currentTurnUserId: previousCurrentTurnUserId,
          turnStartedAtByUserId: previousTurnStartedAtByUserId,
          turnDurationByUserId: previousTurnDurationByUserId,
          turnReasoningFirstAtByUserId: previousTurnReasoningFirstAtByUserId,
          turnReasoningLastAtByUserId: previousTurnReasoningLastAtByUserId,
          queuedMessages: previousQueuedMessages,
          error: i18n.t('common:runtimeActiveTurn')
        })
        await get().recoverActiveTurn()
        await get().refreshThreads()
        return false
      }
      set({
        error: formatRuntimeError(e),
        busy: false,
        currentTurnId: null,
        queuedMessages: previousQueuedMessages,
        ...(shouldOpenSettingsForError(e)
          ? { route: 'settings' as const, settingsSection: settingsSectionForError(e) }
          : {})
      })
      await get().refreshThreads()
      return false
    }
  },

  reviewActiveThread: async (target: ReviewTarget) => {
    if (get().runtimeConnection !== 'ready') {
      set({ error: i18n.t('common:runtimeActionNeedsConnection') })
      return false
    }
    const p = getProvider()
    if (typeof p.reviewThread !== 'function') {
      set({ error: i18n.t('common:reviewUnavailable') })
      return false
    }
    if (get().busy || get().blocks.some(hasPendingRuntimeWork)) {
      set({ error: i18n.t('common:composerQueuePlaceholder') })
      return false
    }
    let activeThreadId = get().activeThreadId
    try {
      if (!activeThreadId) {
        const settings = await rendererRuntimeClient.getSettings()
        const workspaceRoot = normalizeWorkspaceRoot(settings.workspaceRoot)
        if (!workspaceRoot) {
          set({ error: i18n.t('common:workspaceRequiredToCreateThread') })
          return false
        }
        const codeWorkspaceRoots = rememberCodeWorkspaceRoots(get().codeWorkspaceRoots, [workspaceRoot])
        set({ codeWorkspaceRoots })
        const reusableThreadId = await findReusableEmptyThreadId(
          get(),
          p,
          workspaceRoot,
          (thread) => isCodeThread(thread, get().clawChannels)
        )
        const createdThread =
          reusableThreadId == null
            ? await p.createThread({
                workspace: workspaceRoot,
                title: i18n.t('common:slashCommandReviewTitle'),
                mode: 'agent'
              })
            : null
        activeThreadId = reusableThreadId ?? createdThread?.id ?? null
        if (!activeThreadId) throw new Error('Failed to resolve target thread id.')
        set((s) => ({
          activeThreadId,
          codeWorkspaceRoots: rememberCodeWorkspaceRoots(s.codeWorkspaceRoots, [workspaceRoot, createdThread?.workspace]),
          lastSeq: 0,
          inspectorSelectedId: null,
          threads:
            createdThread && !s.threads.some((thread) => thread.id === createdThread.id)
              ? [createdThread, ...s.threads]
              : s.threads
        }))
      }
      const threadSnap = get().threads.find((thread) => thread.id === activeThreadId)
      const selection = get()
      const composerModel = selection.composerModel.trim()
      const providerId = selection.composerProviderId
      const userModelChip = optimisticUserModelLabel(composerModel, threadSnap?.model)
      const seqAtSend = get().lastSeq
      resetBusyRecoveryAttempts()
      const reviewSseGen = abortActiveSse(sseAbortRef)
      clearBusyWatchdog()
      set({
        busy: true,
        lastAppliedDeltaSeq: seqAtSend,
        liveReasoning: '',
        liveAssistant: '',
        error: null,
        currentTurnId: null,
        currentTurnUserId: null
      })
      const { turnId, userMessageItemId } = await p.reviewThread(activeThreadId, target, {
        ...(composerModel ? { model: composerModel } : {}),
        ...(providerId ? { providerId } : {})
      })
      if (userMessageItemId && userModelChip) {
        rememberTurnModel(activeThreadId, userMessageItemId, userModelChip)
      }
      set({ currentTurnId: turnId })
      const ac = attachSseSubscription(sseAbortRef, reviewSseGen)
      if (ac && typeof p.subscribeThreadEvents === 'function') {
        const sink = buildThreadEventSink(set, get, { threadId: activeThreadId, signal: ac.signal, sinceSeq: seqAtSend })
        subscribeThreadEventsWithRecovery(p, activeThreadId, seqAtSend, sink, ac.signal, get)
      }
      armBusyWatchdog(set, get)
      await get().refreshThreads()
      return true
    } catch (e) {
      clearBusyWatchdog()
      set({
        error: formatRuntimeError(e),
        busy: false,
        currentTurnId: null,
        currentTurnUserId: null,
        ...(shouldOpenSettingsForError(e)
          ? { route: 'settings' as const, settingsSection: settingsSectionForError(e) }
          : {})
      })
      await get().refreshThreads()
      return false
    }
  },
  }
}
