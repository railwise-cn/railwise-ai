import type { ReactElement, ReactNode, RefObject } from 'react'
import { Fragment, memo, useMemo, useRef, useState } from 'react'
import { Clock } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ChatBlock, RuntimeConnectionStatus } from '../../agent/types'
import type { ThreadRunActivity } from '../../agent/ag-ui-activity'
import type { ConversationViewMode } from '@shared/app-settings'
import { useChatStore } from '../../store/chat-store'
import { resolveTimelineWorkspaceRoot, useTimelineStores } from './use-timeline-stores'
import { useTimelineScroll } from './use-timeline-scroll'
import { deriveTurnSections } from './derive-turn-sections'
import { MessageTimelineEmptyHero, ThreadForkBanner, ThreadForkPoint } from './message-timeline-empty'
import { GeneratedFilesPanel, MessageBubble } from './message-timeline-bubbles'
import { sourcesForAssistantMessages } from './ConversationSources'
import { ReviewPlanCard, ReviewSummaryCard, TurnChangeSummary, WorkMetaRow, type LiveTurnTimerConfig } from './message-timeline-cards'
import { ProcessStackRows, summarizeToolBlock } from './message-timeline-process'
import { AnimatedWorkLogo } from './AnimatedWorkLogo'
import {
  groupTurns,
  sameTurnContent,
  splitThink,
  stableTurnKey,
  blockHasPendingRuntimeWork,
  type Turn
} from './message-timeline-turns'
import { extractPlanMetadataFromBlock } from '../../plan/plan-tool'
import { planDisplayNameFromRelativePath } from '../../plan/plan-path'
import {
  deriveSemanticProgress,
  isInlineProcessControl,
  isPendingProcessControl,
  stripHallucinatedRuntimeRecords,
  visibleProcessBlocksForMode
} from './conversation-visibility'

export { summarizeToolBlock } from './message-timeline-process'

type Props = {
  blocks: ChatBlock[]
  activeControls?: readonly ChatBlock[]
  replyQuestionId?: string
  pausedTaskQuestionRequestIds?: ReadonlySet<string>
  taskActivity?: ReactNode
  liveReasoning?: string
  live?: string
  activeThreadId: string | null
  runtimeConnection: RuntimeConnectionStatus
  runtimeError?: string | null
  runtimeNotice?: ReactNode
  onRetryConnection: () => void
  onOpenSettings: () => void
  onSelectSuggestion?: (prompt: string) => void
  devPreviewCard?: ReactElement | null
  /** Disables the inline Review Plan card's Build action while a turn runs. */
  planActionsBusy?: boolean
  /** Runs the active plan (Build button on the inline Review Plan card). */
  onBuildPlan?: () => void
  /** Opens/focuses the Plan panel (Open button on the inline card). */
  onOpenPlan?: () => void
  /** Optional surface-aware handler when clicking "Fix citations" in CitationVerifyBadge. */
  onRequestCitationFix?: (prompt: string) => void | Promise<void>
  viewMode?: ConversationViewMode
  professionalSurface?: boolean
}

const TURN_PAGE_SIZE = 18
const AUTO_COLLAPSE_THRESHOLD = 24

function blockScrollStamp(block: ChatBlock | undefined): string {
  if (!block) return ''
  switch (block.kind) {
    case 'user':
    case 'assistant':
    case 'reasoning':
    case 'system':
      return `${block.id}:${block.kind}:${block.text.length}`
    case 'tool':
      return `${block.id}:${block.kind}:${block.status}:${block.summary.length}:${block.detail?.length ?? 0}`
    case 'review':
      return `${block.id}:${block.kind}:${block.status}:${block.reviewText?.length ?? 0}`
    case 'approval':
    case 'user_input':
    case 'compaction':
      return `${block.id}:${block.kind}:${block.status}`
    default:
      return ''
  }
}

export function MessageTimeline({
  blocks,
  activeControls,
  replyQuestionId,
  pausedTaskQuestionRequestIds,
  taskActivity,
  liveReasoning: liveReasoningProp,
  live: liveProp,
  activeThreadId,
  runtimeConnection,
  runtimeError,
  runtimeNotice,
  onRetryConnection,
  onOpenSettings,
  onSelectSuggestion,
  devPreviewCard,
  planActionsBusy,
  onBuildPlan,
  onOpenPlan,
  onRequestCitationFix,
  viewMode = 'concise',
  professionalSurface = false
}: Props): ReactElement {
  const { t } = useTranslation('common')
  const {
    route,
    workspaceRoot,
    chooseWorkspace,
    activeClawChannel,
    busy,
    currentTurnUserId,
    turnStartedAtByUserId,
    turnDurationByUserId,
    turnReasoningFirstAtByUserId,
    turnReasoningLastAtByUserId,
    activeThread
  } = useTimelineStores(activeThreadId)
  const storeLiveReasoning = useChatStore((state) => (liveReasoningProp === undefined ? state.liveReasoning : ''))
  const storeLiveAssistant = useChatStore((state) => (liveProp === undefined ? state.liveAssistant : ''))
  const liveReasoning = liveReasoningProp ?? storeLiveReasoning
  const live = useMemo(
    () => (liveProp !== undefined ? liveProp : stripHallucinatedRuntimeRecords(storeLiveAssistant)),
    [liveProp, storeLiveAssistant]
  )
  const runActivity = useChatStore(state => {
    const activity = state.runActivity
    return activity?.threadId === activeThreadId && activity.runId === state.currentTurnId ? activity : undefined
  })

  const heroRoute: 'chat' | 'claw' = route === 'claw' ? 'claw' : 'chat'
  const hasContent = blocks.length > 0 || Boolean(live || liveReasoning)
  const endRef = useRef<HTMLDivElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)

  const turns = useMemo(() => groupTurns(blocks), [blocks])
  const latestBlock = blocks[blocks.length - 1]
  const scrollContentKey = [
    activeThreadId ?? '',
    turns.length,
    blocks.length,
    blockScrollStamp(latestBlock),
    live.length,
    liveReasoning.length,
    Boolean(runtimeNotice)
  ].join(':')
  const {
    visibleTurnCount,
    hiddenTurnCount,
    loadEarlierTurns,
    collapseEarlierTurns
  } = useTimelineScroll({
    containerRef,
    contentRef,
    endRef,
    activeThreadId,
    pageSize: TURN_PAGE_SIZE,
    autoCollapseThreshold: AUTO_COLLAPSE_THRESHOLD,
    totalTurns: turns.length,
    busy,
    scrollDeps: {
      contentKey: scrollContentKey,
      followEnd: hasContent,
      streaming: Boolean(live.trim() || liveReasoning.trim()),
      userTurnKey: currentTurnUserId ?? ''
    }
  })
  const visibleTurns = useMemo(
    () => (hiddenTurnCount > 0 ? turns.slice(hiddenTurnCount) : turns),
    [hiddenTurnCount, turns]
  )
  const activeControlIds = useMemo(() => activeControls && new Set(activeControls.map(block => block.id)), [activeControls])
  const pendingControlsOutsidePage = useMemo(() => {
    if (!hiddenTurnCount || !activeControls?.length) return []
    const shown = new Set(visibleTurns.flatMap(turn => turn.blocks.map(block => block.id)))
    return visibleProcessBlocksForMode(activeControls.filter(block => isPendingProcessControl(block) && !shown.has(block.id)), viewMode)
  }, [activeControls, hiddenTurnCount, viewMode, visibleTurns])
  const latestTaskActivity = pendingControlsOutsidePage.length ? <>
    {pendingControlsOutsidePage.map(block => <MessageBubble key={block.id} block={block} nested replyInComposer={block.id === replyQuestionId}
      taskPausedQuestion={block.kind === 'user_input' && pausedTaskQuestionRequestIds?.has(block.requestId)} />)}
    {taskActivity}
  </> : taskActivity
  const forkedFromTitle = activeThread?.forkedFromTitle?.trim() ?? ''
  const timelineWorkspaceRoot = resolveTimelineWorkspaceRoot(activeThread, workspaceRoot)
  const forkBoundaryTurnCount =
    typeof activeThread?.forkedFromTurnCount === 'number'
      ? Math.max(0, activeThread.forkedFromTurnCount)
      : undefined

  // Freeze live turn clock while waiting on human approval / user input.
  // The 1-second interval itself lives inside WorkMetaRow's leaf badge so
  // MessageTimeline never re-renders every second during active turns.
  const waitingForHuman = useMemo(() => {
    const latestTurn = turns.at(-1)
    if (!latestTurn || !currentTurnUserId || latestTurn.user?.id !== currentTurnUserId) return false
    return latestTurn.blocks.some(block =>
      isPendingProcessControl(block) && (!activeControlIds || activeControlIds.has(block.id))
    )
  }, [activeControlIds, currentTurnUserId, turns])

  return (
    <div
      ref={containerRef}
      className="ds-chat-timeline ds-no-drag flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden"
    >
      <div ref={contentRef} className="ds-message-timeline-content ds-chat-column-inset mx-auto flex w-full min-w-0 max-w-4xl flex-col gap-8 pb-10 pt-8">
        {!hasContent || !activeThreadId ? (
          <MessageTimelineEmptyHero
            route={heroRoute}
            ready={runtimeConnection === 'ready'}
            hasWorkspace={!!workspaceRoot}
            runtimeError={runtimeError}
            activeClawChannel={activeClawChannel}
            onPickWorkspace={() => void chooseWorkspace()}
            onRetry={onRetryConnection}
            onOpenSettings={onOpenSettings}
            onSelectSuggestion={onSelectSuggestion}
          />
        ) : null}

        {!professionalSurface && activeThread?.forkedFromThreadId ? (
          <ThreadForkBanner parentTitle={forkedFromTitle} />
        ) : null}

        {hiddenTurnCount > 0 ? (
          <div className="flex items-center justify-center">
            <button
              type="button"
              onClick={() => loadEarlierTurns({ userInitiated: true })}
              className="ds-chip rounded-full px-4 py-2 text-[13px] font-medium text-ds-muted transition hover:text-ds-ink"
            >
              {t('timelineShowEarlierTurns', { count: Math.min(hiddenTurnCount, TURN_PAGE_SIZE) })}
            </button>
          </div>
        ) : null}

        {visibleTurns.map((turn, index) => {
          const absoluteTurnIndex = hiddenTurnCount + index
          const userId = turn.user?.id
          const isLive = !!(userId && currentTurnUserId === userId)
          const startedAt = userId ? turnStartedAtByUserId[userId] : undefined
          const recordedDuration = userId ? turnDurationByUserId[userId] : undefined
          const durationMs = recordedDuration
          const liveTimer: LiveTurnTimerConfig | undefined =
            recordedDuration === undefined && busy && isLive && typeof startedAt === 'number'
              ? { active: true, turnKey: userId!, startedAt, waitingForHuman }
              : undefined
          const reasoningFirst = userId ? turnReasoningFirstAtByUserId[userId] : undefined
          const reasoningLast = userId ? turnReasoningLastAtByUserId[userId] : undefined
          const reasoningDurationMs =
            typeof reasoningFirst === 'number' && typeof reasoningLast === 'number'
              ? Math.max(0, reasoningLast - reasoningFirst)
              : undefined
          const turnPending = turn.blocks.some(block => blockHasPendingRuntimeWork(block) &&
            (!activeControlIds || !isPendingProcessControl(block) || activeControlIds.has(block.id)))
          const isLatestTurn = index === visibleTurns.length - 1
          const hasLiveStream = isLatestTurn && !!(liveReasoning.trim() || live.trim())
          const showForkPoint = !professionalSurface &&
            forkBoundaryTurnCount !== undefined && absoluteTurnIndex === forkBoundaryTurnCount
          return (
            <Fragment key={stableTurnKey(turn, absoluteTurnIndex)}>
              {showForkPoint ? <ThreadForkPoint parentTitle={forkedFromTitle} /> : null}
              <MemoMessageTurn
                turn={turn}
                isLatestTurn={isLatestTurn}
                activeControlIds={activeControlIds}
                replyQuestionId={replyQuestionId}
                pausedTaskQuestionRequestIds={pausedTaskQuestionRequestIds}
                taskActivity={isLatestTurn ? latestTaskActivity : undefined}
                professionalSurface={professionalSurface}
                isProcessing={(busy && isLatestTurn) || turnPending || hasLiveStream}
                runActivity={isLatestTurn ? runActivity : undefined}
                liveReasoning={isLatestTurn ? liveReasoning : ''}
                live={isLatestTurn ? live : ''}
                durationMs={durationMs}
                liveTimer={liveTimer}
                reasoningDurationMs={reasoningDurationMs}
                devPreviewCard={isLatestTurn ? devPreviewCard : null}
                planActionsBusy={planActionsBusy}
                onBuildPlan={onBuildPlan}
                onOpenPlan={onOpenPlan}
                onRequestCitationFix={onRequestCitationFix}
                viewportRef={containerRef}
                workspaceRoot={timelineWorkspaceRoot}
                activeThreadId={activeThreadId}
                viewMode={viewMode}
              />
            </Fragment>
          )
        })}

        {!professionalSurface && forkBoundaryTurnCount !== undefined &&
        forkBoundaryTurnCount === turns.length &&
        hasContent ? (
          <ThreadForkPoint parentTitle={forkedFromTitle} />
        ) : null}

        {hiddenTurnCount === 0 && turns.length > TURN_PAGE_SIZE && turns.length > AUTO_COLLAPSE_THRESHOLD && !busy ? (
          <div className="flex items-center justify-center">
            <button
              type="button"
              onClick={() => {
                collapseEarlierTurns()
              }}
              className="rounded-full px-3 py-1.5 text-[12.5px] font-medium text-ds-faint transition hover:bg-ds-hover hover:text-ds-ink"
            >
              {t('timelineCollapseEarlierTurns')}
            </button>
          </div>
        ) : null}

        {blocks.length === 0 && (live || liveReasoning) ? (
          <MemoMessageTurn
            turn={{ blocks: [] }}
            taskActivity={taskActivity}
            professionalSurface={professionalSurface}
            isProcessing={busy}
            runActivity={runActivity}
            liveReasoning={liveReasoning}
            live={live}
            devPreviewCard={devPreviewCard}
            onRequestCitationFix={onRequestCitationFix}
            viewportRef={containerRef}
            workspaceRoot={timelineWorkspaceRoot}
            activeThreadId={activeThreadId}
            viewMode={viewMode}
            liveTimer={
              busy && currentTurnUserId && typeof turnStartedAtByUserId[currentTurnUserId] === 'number'
                ? { active: true, turnKey: currentTurnUserId, startedAt: turnStartedAtByUserId[currentTurnUserId], waitingForHuman }
                : undefined
            }
            reasoningDurationMs={(() => {
              if (!currentTurnUserId) return undefined
              const first = turnReasoningFirstAtByUserId[currentTurnUserId]
              const last = turnReasoningLastAtByUserId[currentTurnUserId]
              if (typeof first !== 'number' || typeof last !== 'number') return undefined
              return Math.max(0, last - first)
            })()}
          />
        ) : null}
        {blocks.length === 0 && !live && !liveReasoning ? taskActivity : null}
        {runtimeNotice}
        <div ref={endRef} aria-hidden className="h-px w-full shrink-0" />
      </div>
    </div>
  )
}

function MessageTurn({
  turn,
  isLatestTurn = false,
  activeControlIds,
  replyQuestionId,
  pausedTaskQuestionRequestIds,
  taskActivity,
  isProcessing,
  runActivity,
  liveReasoning,
  live,
  durationMs,
  liveTimer,
  reasoningDurationMs,
  devPreviewCard,
  planActionsBusy,
  onBuildPlan,
  onOpenPlan,
  onRequestCitationFix,
  viewportRef,
  workspaceRoot,
  activeThreadId,
  viewMode,
  professionalSurface
}: {
  turn: Turn
  isLatestTurn?: boolean
  activeControlIds?: ReadonlySet<string>
  replyQuestionId?: string
  pausedTaskQuestionRequestIds?: ReadonlySet<string>
  taskActivity?: ReactNode
  isProcessing: boolean
  runActivity?: ThreadRunActivity
  liveReasoning: string
  live: string
  durationMs?: number
  liveTimer?: LiveTurnTimerConfig
  reasoningDurationMs?: number
  devPreviewCard?: ReactElement | null
  planActionsBusy?: boolean
  onBuildPlan?: () => void
  onOpenPlan?: () => void
  onRequestCitationFix?: (prompt: string) => void | Promise<void>
  viewportRef: RefObject<HTMLDivElement | null>
  workspaceRoot: string
  activeThreadId: string | null
  viewMode: ConversationViewMode
  professionalSurface: boolean
}): ReactElement {
  const { t } = useTranslation('common')
  // Inline Review Plan card: surfaced under a turn that produced a
  // successful `create_plan` result so the user can open/build the plan
  // without leaving the conversation.
  const planResult = useMemo(() => {
    if (isProcessing) return null
    for (let index = turn.blocks.length - 1; index >= 0; index -= 1) {
      const block = turn.blocks[index]
      if (block.kind !== 'tool' || block.status !== 'success') continue
      const meta = extractPlanMetadataFromBlock(block)
      if (meta) return meta
    }
    return null
  }, [turn.blocks, isProcessing])
  const { think: liveThink, content: liveContent } = splitThink(live)
  const liveProcessText = [liveReasoning, liveThink].filter(Boolean).join('\n\n')
  const [workExpanded, setWorkExpanded] = useState(false)

  const { processBlocks, assistantContentBlocks, generatedFileBlocks, turnFileChanges, interruptionKind } = useMemo(
    () =>
      deriveTurnSections({
        turn,
        isProcessing,
        liveProcessText,
        liveContent,
        workspaceRoot,
        foldIntermediateNarration: viewMode === 'concise'
      }),
    [turn, isProcessing, liveProcessText, liveContent, workspaceRoot, viewMode]
  )
  const reviewBlocks = useMemo(
    () => turn.blocks.filter((block) => block.kind === 'review'),
    [turn.blocks]
  )

  const visibleProcessBlocks = useMemo(
    () => visibleProcessBlocksForMode(processBlocks, viewMode),
    [processBlocks, viewMode]
  )
  const inlineControls = visibleProcessBlocks.filter(isInlineProcessControl)
  const shownInlineControls = inlineControls.filter(block => !activeControlIds || !isPendingProcessControl(block) || activeControlIds.has(block.id))
  const visibleMessages = new Map([...assistantContentBlocks, ...(professionalSurface ? [] : shownInlineControls)].map(block => [block.id, block]))
  const orderedMessages: ChatBlock[] = []
  for (const source of turn.blocks) {
    const message = visibleMessages.get(source.id)
    if (message) orderedMessages.push(message)
    visibleMessages.delete(source.id)
  }
  orderedMessages.push(...visibleMessages.values())
  const showingPendingControl = shownInlineControls.some(isPendingProcessControl)
  const conversationSources = useMemo(
    () => sourcesForAssistantMessages(turn.blocks),
    [turn.blocks]
  )
  const restoredWaiting = inlineControls.some(block => block.kind === 'approval' && block.status === 'pending') ? 'waiting_approval'
    : inlineControls.some(block => block.kind === 'user_input' && block.status === 'pending') ? 'waiting_user' : undefined
  const semanticProgress = useMemo(
    () => deriveSemanticProgress(processBlocks, isProcessing),
    [processBlocks, isProcessing]
  )
  const processStepBlocks = useMemo(
    () => visibleProcessBlocks.filter((block) => !isInlineProcessControl(block)),
    [visibleProcessBlocks]
  )
  const hasProcess = isProcessing || processStepBlocks.length > 0

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {turn.user ? <MessageBubble block={turn.user} professionalSurface={professionalSurface} /> : null}

      {hasProcess ? (
        <div className="flex flex-col gap-1 pb-2">
          {professionalSurface
            ? <p role="status" className="py-0.5 text-[13px] font-medium text-ds-muted">{t('engineeringRuntimeProcessing')}</p>
            : <WorkMetaRow
              processing={isProcessing}
              durationMs={durationMs}
              liveTimer={liveTimer}
              reasoningDurationMs={reasoningDurationMs}
              stepCount={processStepBlocks.length}
              expanded={workExpanded}
              onToggle={() => setWorkExpanded(value => !value)}
            />}
          {!professionalSurface && workExpanded && processStepBlocks.length > 0 ? (
            <div className="mt-1 border-l-2 border-ds-border-muted/45 pl-3">
              <ProcessStackRows blocks={processStepBlocks} processing={isProcessing} />
            </div>
          ) : null}
        </div>
      ) : null}

      {orderedMessages.map(block => (
        <MessageBubble key={block.id} block={block} nested={isInlineProcessControl(block)}
          workspaceRoot={workspaceRoot}
          professionalSurface={professionalSurface} replyInComposer={block.id === replyQuestionId}
          sources={block.kind === 'assistant' && !professionalSurface
            ? conversationSources.byAssistantId.get(block.id) ?? (block.id === 'live-assistant' ? conversationSources.pendingSources : undefined)
            : undefined}
          taskPausedQuestion={block.kind === 'user_input' && pausedTaskQuestionRequestIds?.has(block.requestId)}
          onRequestCitationFix={onRequestCitationFix} />
      ))}

      {!isProcessing && !professionalSurface && interruptionKind && (!isLatestTurn || interruptionKind === 'interrupted') ? (
        <div
          role="status"
          data-testid="turn-interruption-notice"
          className="inline-flex w-fit max-w-full items-center gap-1.5 rounded-lg border border-ds-border-muted bg-ds-subtle px-2.5 py-1 text-[12px] text-ds-muted"
        >
          <Clock className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
          <span>{t(interruptionKind === 'budget' ? 'turnInterruptedBudgetNotice' : 'turnInterruptedGenericNotice')}</span>
        </div>
      ) : null}

      <GeneratedFilesPanel
        blocks={generatedFileBlocks}
        workspaceRoot={workspaceRoot}
        activeThreadId={activeThreadId}
        professionalSurface={professionalSurface}
      />

      {!professionalSurface ? reviewBlocks.map((review) => (
        <ReviewSummaryCard key={review.id} review={review} />
      )) : null}

      {isProcessing && !professionalSurface && !(activeControlIds && showingPendingControl) ? <LiveTurnProgressRow progress={semanticProgress} activity={runActivity} restoredWaiting={restoredWaiting} /> : null}

      {taskActivity}

      {!isProcessing && !professionalSurface && devPreviewCard ? devPreviewCard : null}

      {planResult && !professionalSurface ? (
        <ReviewPlanCard
          title={planResult.title?.trim() || planDisplayNameFromRelativePath(planResult.relativePath)}
          relativePath={planResult.relativePath}
          busy={planActionsBusy === true}
          onOpen={onOpenPlan}
          onBuild={onBuildPlan}
        />
      ) : null}

      {!isProcessing && !professionalSurface && turnFileChanges.length > 0 ? (
        <TurnChangeSummary changes={turnFileChanges} viewportRef={viewportRef} />
      ) : null}
    </div>
  )
}

function LiveTurnProgressRow({ progress, activity, restoredWaiting }: {
  progress: ReturnType<typeof deriveSemanticProgress>
  activity?: ThreadRunActivity
  restoredWaiting?: 'waiting_approval' | 'waiting_user'
}): ReactElement {
  const { t } = useTranslation('common')
  const waiting = activity?.status === 'waiting_approval' || activity?.status === 'waiting_user' ? activity.status : restoredWaiting
  const phase = activity?.status === 'running' && activity.phase !== 'working' ? activity.phase : progress.phase
  const activeStepSummary = !waiting && progress.activeTool ? summarizeToolBlock(progress.activeTool, t) : ''

  return (
    <div role="status" className="flex w-fit max-w-full items-center gap-2 py-0.5 text-[14px] font-medium text-ds-muted">
      {!waiting ? <span className="ds-work-logo-slot ds-work-logo-slot-sm mr-0.5">
        <AnimatedWorkLogo active phase="trail" size="sm" />
      </span> : null}
      <span className={waiting ? undefined : 'ds-shiny-text'}>
        {waiting ? t(`taskRunStatus_${waiting}`) : t(`semanticProgress_${phase}`, { count: progress.operationCount })}
      </span>
      {activeStepSummary ? (
        <span className="max-w-md truncate font-mono text-[12.5px] font-normal text-ds-faint">
          · {activeStepSummary}
        </span>
      ) : null}
    </div>
  )
}

const MemoMessageTurn = memo(MessageTurn, (prev, next) => (
  sameTurnContent(prev.turn, next.turn) &&
  prev.isLatestTurn === next.isLatestTurn &&
  prev.activeControlIds === next.activeControlIds &&
  prev.replyQuestionId === next.replyQuestionId &&
  prev.pausedTaskQuestionRequestIds === next.pausedTaskQuestionRequestIds &&
  prev.taskActivity === next.taskActivity &&
  prev.isProcessing === next.isProcessing &&
  prev.runActivity === next.runActivity &&
  prev.liveReasoning === next.liveReasoning &&
  prev.live === next.live &&
  prev.durationMs === next.durationMs &&
  prev.liveTimer?.active === next.liveTimer?.active &&
  prev.liveTimer?.turnKey === next.liveTimer?.turnKey &&
  prev.liveTimer?.startedAt === next.liveTimer?.startedAt &&
  prev.liveTimer?.waitingForHuman === next.liveTimer?.waitingForHuman &&
  prev.reasoningDurationMs === next.reasoningDurationMs &&
  prev.devPreviewCard === next.devPreviewCard &&
  prev.planActionsBusy === next.planActionsBusy &&
  prev.onBuildPlan === next.onBuildPlan &&
  prev.onOpenPlan === next.onOpenPlan &&
  prev.onRequestCitationFix === next.onRequestCitationFix &&
  prev.viewportRef === next.viewportRef &&
  prev.workspaceRoot === next.workspaceRoot &&
  prev.activeThreadId === next.activeThreadId &&
  prev.viewMode === next.viewMode &&
  prev.professionalSurface === next.professionalSurface
))
