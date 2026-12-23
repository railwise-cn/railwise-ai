import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { AlertTriangle, CheckCircle2, Clock, FileText, Loader2, PauseCircle, Play } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { TaskAttentionV1, TaskInputV1, TaskOperationReceiptV1, TaskRunStatus, TaskRunV1 } from '@shared/agent-workbench'
import type { ExternalTaskCapabilityCard } from '@shared/task-command'
import { currentTaskBranch } from '@shared/task-projection'
import { groupWorkspaceTasks, taskGroupArtifacts, type TaskWorkspaceTaskGroup } from '@shared/task-workspace-projection'
import { isBudgetExhaustedTask, isExecutionGrantExpiredCapability, isMatchingExecutionGrantExpiredAttention, taskDisplayTitle, taskProgressReason } from '@shared/task-presentation'
import { taskArtifactValidationLabelKey } from '@shared/task-artifact-source-evidence'
import { refreshTaskState, useTaskState } from '../../store/task-live-store'
import { projectTaskRunActivity, taskReasonKey } from '../../agent/ag-ui-activity'
import { getProvider } from '../../agent/registry'
import type { ChatBlock, ThreadTodoList } from '../../agent/types'
import { formatRuntimeError } from '../../lib/format-runtime-error'
import { foregroundTaskArtifactPreview } from '../../lib/use-task-artifact-preview'
import { isPptProcessArtifactPath } from '../../lib/session-deliverables'
import { previewWorkspaceFile } from '../../lib/workspace-file-preview'
import { TaskAttentionCard, type TaskComposerQuestion } from '../tasks/TaskAttentionCard'
import { TaskExecutionEvidence } from '../tasks/TaskExecutionEvidence'
import { TaskPublicQueryRecoveryCard } from '../tasks/TaskPublicQueryRecoveryCard'
import { AssistantMarkdown } from './AssistantMarkdown'
import { capabilityCardMatchesAttention } from './CapabilityRequiredCard'
import { ConversationChecklistDetails } from './ConversationChecklist'
import { redactRuntimeText } from './conversation-visibility'

type Props = {
  threadId: string | null
  runtimeReady: boolean
  conversationActive?: boolean
  conversationHasError?: boolean
  latestUserMessageAt?: string
  linkedTask?: { id: string; threadId: string }
  conversationControls?: readonly ChatBlock[]
  composerReplies?: boolean
  inlineCapabilityCards?: readonly ExternalTaskCapabilityCard[]
  inlineRequests?: readonly string[]
  visibleMessageIds?: ReadonlySet<string>
  onSupplement?: () => void
  onQuickConfirm?: (prompt: string) => void | Promise<void>
  latestAssistantText?: string
  onPickAttachments?: () => void
  onComposerQuestionChange?: (question: TaskComposerQuestion | null) => void
  onOpenArtifact?: (task: TaskRunV1, artifact: TaskRunV1['artifacts'][number]) => void | Promise<void>
}

type TaskAction = 'resume' | 'retry' | 'extend_and_continue' | 'pause' | 'cancel'
type RevisionRequest = { expectedRevision: number; idempotencyKey: string }
const ACTIVE_STATUSES = new Set<TaskRunStatus>(['queued', 'running', 'retrying'])
const TERMINAL_STATUSES = new Set<TaskRunStatus>(['completed', 'failed', 'cancelled'])
const EMPTY_CONTROLS: readonly ChatBlock[] = []
const taskButtonClass = 'max-w-full rounded-lg border border-ds-border bg-ds-card px-2.5 py-1.5 text-left text-xs font-medium text-ds-ink transition hover:bg-ds-hover disabled:opacity-50'

type AnsweredTaskQuestion = { requestId: string; question: string; answer: string }
type PausedTaskQuestion = { turnId: string; requestId: string; questions: string[] }

function isTaskQuestionAnswer(input: TaskInputV1): boolean {
  return input.kind === 'supplement' && input.idempotencyKey.startsWith('user-input:')
}

function answeredQuestionsFromThread(thread: unknown, inputs: TaskInputV1[]): AnsweredTaskQuestion[] {
  if (!thread || typeof thread !== 'object' || !('turns' in thread) || !Array.isArray(thread.turns)) return []
  const answers = new Map(inputs.filter(isTaskQuestionAnswer)
    .map(input => [input.idempotencyKey.slice('user-input:'.length), input.text]))
  const result: AnsweredTaskQuestion[] = []
  for (const turn of thread.turns) {
    if (!turn || typeof turn !== 'object' || !('items' in turn) || !Array.isArray(turn.items)) continue
    for (const item of turn.items) {
      if (!item || typeof item !== 'object' || !('kind' in item) || item.kind !== 'user_input' ||
        !('inputId' in item) || typeof item.inputId !== 'string' || !('questions' in item) || !Array.isArray(item.questions) || item.questions.length !== 1) continue
      const question = item.questions[0]
      if (!question || typeof question !== 'object' || !('question' in question) || typeof question.question !== 'string' ||
        !('options' in question) || !Array.isArray(question.options) || question.options.length > 0) continue
      const answer = answers.get(item.inputId)
      if (answer === undefined) continue
      result.push({ requestId: item.inputId, question: question.question, answer })
    }
  }
  return result
}

function pausedQuestionFromThread(thread: unknown, turnId: string | undefined, inputs: TaskInputV1[]): PausedTaskQuestion | null {
  if (!turnId || !thread || typeof thread !== 'object' || !('turns' in thread) || !Array.isArray(thread.turns)) return null
  const turn = thread.turns.find(value => value && typeof value === 'object' && 'id' in value && value.id === turnId)
  if (!turn || typeof turn !== 'object' || !('items' in turn) || !Array.isArray(turn.items)) return null
  const answeredRequestIds = new Set(inputs.filter(isTaskQuestionAnswer)
    .map(input => input.idempotencyKey.slice('user-input:'.length)))
  const item = [...turn.items].reverse().find(value => value && typeof value === 'object' && 'kind' in value && value.kind === 'user_input' &&
    'status' in value && (value.status === 'pending' || value.status === 'cancelled') &&
    'inputId' in value && typeof value.inputId === 'string' && !answeredRequestIds.has(value.inputId) &&
    'questions' in value && Array.isArray(value.questions))
  if (!item || typeof item !== 'object' || !('inputId' in item) || typeof item.inputId !== 'string' || !('questions' in item)) return null
  const questions = item.questions.flatMap((question: unknown) => {
    if (!question || typeof question !== 'object') return []
    if ('question' in question && typeof question.question === 'string' && question.question.trim()) return [question.question.trim()]
    if ('label' in question && typeof question.label === 'string' && question.label.trim()) return [question.label.trim()]
    return []
  })
  return questions.length ? { turnId, requestId: item.inputId, questions } : null
}

export function taskProgress(task: TaskRunV1): { completed: number; total: number } {
  return { completed: task.nodes.filter((node) => node.status === 'completed').length, total: task.nodes.length }
}

export function taskNeedsAttention(task: TaskRunV1): boolean {
  return ['stalled', 'waiting_user', 'waiting_approval', 'failed'].includes(task.status)
}

function pendingForBranch(members: TaskRunV1[], attention: readonly TaskAttentionV1[], allowThreadFallback = true): TaskAttentionV1[] {
  return attention.filter(item => item.status === 'pending' && members.some(owner => !TERMINAL_STATUSES.has(owner.status) &&
    (item.taskId ? item.taskId === owner.id : allowThreadFallback && item.threadId &&
      (item.threadId === owner.threadId || (owner.originThreadId && item.threadId === owner.originThreadId)))))
}

function isInTimeline(item: TaskAttentionV1, { inlineRequests, inlineCapabilityCards }: Pick<Props, 'inlineRequests' | 'inlineCapabilityCards'>): boolean {
  return Boolean(inlineRequests?.includes(item.id) || item.requestId && inlineRequests?.includes(item.requestId) ||
    inlineCapabilityCards?.some(card => capabilityCardMatchesAttention(card, item)))
}

export function TaskRunStatusBar(props: Props): ReactElement | null {
  const live = useTaskState(props.runtimeReady)
  const linkedId = props.linkedTask?.threadId === props.threadId ? props.linkedTask?.id : undefined
  const conversationControls = (props.threadId && props.conversationControls) || EMPTY_CONTROLS
  const presented = useMemo(() => ({
    inlineRequests: props.inlineRequests ?? conversationControls.flatMap(block => {
      if (block.kind === 'approval') return [block.approvalId]
      if (block.kind === 'user_input') return [block.requestId]
      if (block.kind === 'assistant' && block.intentCard) return [block.intentCard.attentionId]
      return []
    }),
    inlineCapabilityCards: props.inlineCapabilityCards ?? conversationControls.flatMap(block =>
      block.kind === 'assistant' && block.capabilityCard ? [block.capabilityCard] : [])
  }), [conversationControls, props.inlineRequests, props.inlineCapabilityCards])
  const groups = useMemo(() => props.threadId ? groupWorkspaceTasks(live.tasks).filter(({ root, all }) => {
    if (root.parentTaskId || root.visible === false || root.visibility === 'internal') return false
    const matchesThread = root.originThreadId === props.threadId || root.threadId === props.threadId || all.some(item => item.id === linkedId)
    if (!matchesThread) return false
    if (root.visibility === 'chat') {
      return pendingForBranch(all, live.attention, false).some(item => !isInTimeline(item, presented))
    }
    return true
  }) : [],
  [live.attention, live.tasks, linkedId, presented, props.threadId])
  const primary = groups.find(({ all }) => linkedId ? all.some(item => item.id === linkedId) : false) ?? groups[0]

  if (!primary) return null
  const primaryCreatedMs = Date.parse(primary.root.createdAt)
  const otherActive = groups.filter(group => {
    if (group === primary) return false
    const branch = currentTaskBranch(group.all, group.root)
    const hasNonInlineAttention = pendingForBranch(branch.members, live.attention, false).some(item => !isInTimeline(item, presented))
    if (hasNonInlineAttention) return true
    if (ACTIVE_STATUSES.has(branch.current.status)) return true
    if (branch.current.status === 'paused') {
      const groupCreatedMs = Date.parse(group.root.createdAt)
      if (Number.isFinite(primaryCreatedMs) && Number.isFinite(groupCreatedMs) && groupCreatedMs < primaryCreatedMs) {
        return false
      }
      return true
    }
    return false
  })
  const primaryBranch = currentTaskBranch(primary.all, primary.root)
  const primaryPending = pendingForBranch(primaryBranch.members, live.attention, true)
  const primaryHasNonInlineAttention = primaryPending.some(item => !isInTimeline(item, presented))
  const primaryTerminalTimestampMs = Date.parse(primaryBranch.current.finishedAt ?? primaryBranch.current.updatedAt)
  const latestUserMessageMs = props.latestUserMessageAt ? Date.parse(props.latestUserMessageAt) : Number.NaN
  const supersededByNewerUserTurn =
    Number.isFinite(latestUserMessageMs) &&
    Number.isFinite(primaryTerminalTimestampMs) &&
    latestUserMessageMs > primaryTerminalTimestampMs + 2_000
  const hideStalePrimary = Boolean(
    TERMINAL_STATUSES.has(primaryBranch.current.status) &&
    primaryPending.length === 0 &&
    (props.conversationActive || props.conversationHasError || supersededByNewerUserTurn)
  )
  const hideRedundantInThreadActivePrimary = Boolean(
    props.conversationActive &&
    primaryBranch.current.threadId === props.threadId &&
    ACTIVE_STATUSES.has(primaryBranch.current.status) &&
    !primaryHasNonInlineAttention
  )
  const current = [
    ...(!hideStalePrimary && !hideRedundantInThreadActivePrimary ? [primary] : []),
    ...otherActive
  ]
  const visibleTaskIds = new Set(current.map(group => currentTaskBranch(group.all, group.root).current.id))
  const historicalTasks = (hideStalePrimary || hideRedundantInThreadActivePrimary)
    ? []
    : groups.flatMap(group => currentTaskBranch(group.all, group.root).members
        .filter(task => TERMINAL_STATUSES.has(task.status) && !visibleTaskIds.has(task.id)))
  if (current.length === 0 && historicalTasks.length === 0) return null
  return <div className="my-1.5 min-w-0 rounded-xl border border-ds-border-muted bg-ds-subtle px-3.5 py-2 empty:hidden">
    {current.map(group => <ConversationTask key={group.root.id} {...props} {...presented} group={group} live={live}
      composerReplies={props.composerReplies && current.length === 1}
      showTitle={current.length > 1} isPrimary={group === primary} />)}
    {historicalTasks.map(task => <CompletedTaskQuestionHistory key={task.id} task={task} runtimeReady={props.runtimeReady} />)}
  </div>
}

function ConversationTask({ group, live, threadId, runtimeReady, conversationControls = EMPTY_CONTROLS, inlineCapabilityCards, inlineRequests, composerReplies, visibleMessageIds, onSupplement, onQuickConfirm, latestAssistantText, onPickAttachments, onComposerQuestionChange, onOpenArtifact, showTitle, isPrimary }: Props & {
  group: TaskWorkspaceTaskGroup
  live: ReturnType<typeof useTaskState>
  showTitle: boolean
  isPrimary: boolean
}): ReactElement {
  const { t } = useTranslation('common')
  const { current: task, members } = currentTaskBranch(group.all, group.root)
  const pending = pendingForBranch(members, live.attention, isPrimary)
  const onlyAttention = pending.length === 1 ? pending[0] : undefined
  const attentionKind = onlyAttention?.kind
  const attentionId = onlyAttention?.requestId
  const attentionTitle = onlyAttention?.title
  const attentionQuestions = onlyAttention?.payload?.questions
  const questionForHistory = isPrimary && onlyAttention?.kind === 'question' && Array.isArray(attentionQuestions) && attentionQuestions.length === 1
    ? attentionQuestions[0] as Record<string, unknown> : undefined
  const questionHistoryRequestId = typeof onlyAttention?.requestId === 'string' && questionForHistory &&
    (!Array.isArray(questionForHistory.options) || questionForHistory.options.length === 0) ? onlyAttention.requestId : undefined
  const questionHistoryText = questionForHistory
    ? (typeof questionForHistory.label === 'string' ? questionForHistory.label
      : typeof questionForHistory.question === 'string' ? questionForHistory.question : onlyAttention?.message)
    : undefined
  const hasUnrelatedConversationQuestion = conversationControls.some(block =>
    block.kind === 'user_input' && block.status === 'pending' && block.requestId !== attentionId)
  const [answeredQuestions, setAnsweredQuestions] = useState<AnsweredTaskQuestion[]>([])
  const [pausedQuestion, setPausedQuestion] = useState<PausedTaskQuestion | null>(null)
  const taskQuestion = useMemo(() => {
    if (!composerReplies || task.status !== 'waiting_user' || !task.activeTurnId || attentionKind !== 'question' ||
      !threadId || !attentionId || hasUnrelatedConversationQuestion || !Array.isArray(attentionQuestions) || attentionQuestions.length !== 1) return null
    const value = attentionQuestions[0]
    if (!value || typeof value !== 'object' || !('id' in value) || typeof value.id !== 'string') return null
    const record = value as Record<string, unknown>
    if (Array.isArray(record.options) && record.options.length > 0) return null
    return { taskId: task.id, threadId, requestId: attentionId, questionId: value.id,
      label: typeof record.label === 'string' ? record.label : typeof record.question === 'string' ? record.question : attentionTitle ?? '需要补充信息' }
  }, [attentionId, attentionKind, attentionQuestions, attentionTitle, composerReplies, hasUnrelatedConversationQuestion, task.activeTurnId, task.id, task.status, threadId])
  useEffect(() => {
    if (!onComposerQuestionChange) return
    onComposerQuestionChange(taskQuestion)
    return () => onComposerQuestionChange(null)
  }, [onComposerQuestionChange, taskQuestion])
  useEffect(() => {
    if (!runtimeReady || !task.threadId || typeof window.workwise?.runtimeRequest !== 'function' ||
      typeof window.workwise.listTaskInputs !== 'function') return
    let active = true
    void Promise.all([
      window.workwise.runtimeRequest(`/v1/threads/${encodeURIComponent(task.threadId)}`, 'GET'),
      window.workwise.listTaskInputs(task.id)
    ]).then(([threadResponse, inputs]) => {
      if (!active) return
      const thread = threadResponse.ok ? JSON.parse(threadResponse.body) : null
      const history = threadResponse.ok
        ? answeredQuestionsFromThread(thread, inputs)
        : []
      setPausedQuestion(task.status === 'paused' ? pausedQuestionFromThread(thread, task.activeTurnId, inputs) : null)
      if (questionHistoryRequestId && questionHistoryText) {
        const answer = inputs.find(input => input.kind === 'supplement' && input.idempotencyKey === `user-input:${questionHistoryRequestId}`)?.text
        if (answer !== undefined && !history.some(item => item.requestId === questionHistoryRequestId)) {
          history.push({ requestId: questionHistoryRequestId, question: questionHistoryText, answer })
        }
      }
      setAnsweredQuestions(history)
    }).catch(() => {})
    return () => { active = false }
  }, [questionHistoryRequestId, questionHistoryText, runtimeReady, task.activeTurnId, task.id, task.revision, task.status, task.threadId])
  const isInline = (item: TaskAttentionV1): boolean => isInTimeline(item, { inlineRequests, inlineCapabilityCards })
  const remainingAttention = pending.filter(item => {
    if (isInline(item)) return false
    if (item.kind === 'approval' || item.kind === 'question') return true
    if (item.payload?.kind !== 'capability_required') return ['task_input_intent', 'external_provider_choice'].includes(String(item.payload?.kind))
    if (!isExecutionGrantExpiredCapability(item.payload.capability)) return true
    const owner = members.find(member => member.id === item.taskId)
    return Boolean(owner && taskProgressReason(owner, '') === item.message && isMatchingExecutionGrantExpiredAttention(item, owner))
  })
  const allArtifacts = taskGroupArtifacts(group)
  const visibleDeliverables = allArtifacts.filter(
    ({ artifact }) => !isPptProcessArtifactPath(artifact.relativePath)
  )
  const artifacts = visibleDeliverables.length > 0 || task.status !== 'completed'
    ? visibleDeliverables
    : allArtifacts
  const legacyWorkerResponse = task.status === 'completed' && task.threadId !== threadId &&
    !visibleMessageIds?.has(`item_command_task_result_${task.id}_receipt`) ? task.finalResponse : undefined
  const sample = live.progress?.[task.id]
  const workerThreadId = task.threadId === threadId ? undefined : task.threadId
  const [workerChecklist, setWorkerChecklist] = useState<ThreadTodoList | null>(null)
  const checklist = workerChecklist?.threadId === workerThreadId ? workerChecklist : null
  // The worker records steps on its own thread. Read the snapshot on durable
  // changes and on the existing progress feed without opening its approval stream.
  useEffect(() => {
    if (!runtimeReady || !workerThreadId) return
    let active = true
    void getProvider().getThreadTodos?.(workerThreadId).then(todos => {
      if (active && (!todos || todos.threadId === workerThreadId)) setWorkerChecklist(todos)
    }).catch(() => undefined)
    return () => { active = false }
  }, [runtimeReady, workerThreadId, task.revision, sample?.sampledAt])
  const activity = projectTaskRunActivity(task, sample, artifacts.length, pending, artifacts.map(entry => ({ taskId: entry.task.id, artifactId: entry.artifact.id })))
  const running = ACTIVE_STATUSES.has(task.status)
  const canPause = running || task.status === 'waiting_user' && Boolean(task.activeTurnId)
  const actions = task.presentation?.actions
  const verify = actions?.includes('verify') || pending.some(item => item.presentation?.actions.includes('verify'))
  const needsReview = pending.length > 0
  const canReplyInComposer = isPrimary && composerReplies && task.status === 'waiting_user' && Boolean(task.activeTurnId) &&
    !hasUnrelatedConversationQuestion && (!task.presentation || task.presentation.reason === 'input_required') && pending.length === 1
  const legacyBudgetCancelled =
    task.status === 'cancelled' && isBudgetExhaustedTask(task)
  const canResume = !verify && (task.status === 'paused' || !needsReview && (actions?.includes('resume') ?? ['stalled', 'waiting_user'].includes(task.status)))
  const canRetry = !verify && !needsReview && (actions?.includes('retry') ?? (task.status === 'failed' || legacyBudgetCancelled))
  const canSupplement = !verify && !(pending.some(item => item.kind === 'question' || item.kind === 'approval')) &&
    (actions?.includes('supplement') || !actions && ['stalled', 'waiting_user', 'paused'].includes(task.status))
  const canPickSource = canSupplement || pending.some(item => item.kind === 'approval' &&
    (item.presentation?.scope === 'host' || item.message.startsWith('Run request_host_shell\n')))
  const pausedQuestionToShow = task.status === 'paused' && pausedQuestion?.turnId === task.activeTurnId &&
    !pending.some(item => item.kind === 'question') ? pausedQuestion : null
  const [busy, setBusy] = useState<TaskAction | 'confirm' | null>(null)
  const inFlight = useRef(false)
  const requests = useRef(new Map<string, RevisionRequest>())
  const extendedBudgetKeys = useRef(new Set<string>())
  const [message, setMessage] = useState('')
  const [acknowledgement, setAcknowledgement] = useState<{ text: string; taskId: string; turnId?: string; status: TaskRunStatus }>()
  const [resultsOpen, setResultsOpen] = useState(false)
  const [verifyOpen, setVerifyOpen] = useState(false)
  const notice = message || (acknowledgement?.taskId === task.id && acknowledgement.turnId === task.activeTurnId &&
    acknowledgement.status === task.status ? acknowledgement.text : '')
  const acknowledge = (text: string): void => {
    setAcknowledgement({ text, taskId: task.id, turnId: task.activeTurnId, status: task.status })
  }
  useEffect(() => {
    if (!runtimeReady || task.status !== 'waiting_approval' || pending.length > 0) return
    void refreshTaskState()
  }, [runtimeReady, task.id, task.revision, task.status, pending.length])
  const disabled = !runtimeReady || Boolean(live.error) || Boolean(busy)
  const rawReason = taskProgressReason(task, t('taskApprovalReviewHint'))
  const isBudgetStopped =
    !running &&
    (activity?.presentation?.reason === 'execution_budget' || isBudgetExhaustedTask(task))
  const canExtendBudget =
    !verify &&
    !needsReview &&
    !running &&
    group.root.budget.version === 2 &&
    !group.root.parentTaskId &&
    (!group.root.rootTaskId || group.root.rootTaskId === group.root.id) &&
    (actions?.includes('extend_budget') || legacyBudgetCancelled || isBudgetStopped)
  const confirmContext = [rawReason, task.finalResponse, latestAssistantText].filter(Boolean).join('\n')
  const looksLikeOutlineOrPlanConfirmation =
    /(?:确认|按此|是否继续|大纲|方案|confirm|outline|proceed|approve)/i.test(confirmContext) &&
    !/(?:缺少|请上传|请提供.*资料|missing.*file|upload.*source)/i.test(rawReason ?? '')
  const canQuickConfirm = Boolean(
    onQuickConfirm &&
    task.status === 'waiting_user' &&
    canSupplement &&
    !canExtendBudget &&
    !needsReview &&
    looksLikeOutlineOrPlanConfirmation
  )

  const handleQuickConfirm = async (): Promise<void> => {
    if (!onQuickConfirm || disabled || inFlight.current) return
    inFlight.current = true
    setBusy('confirm')
    setMessage('')
    try {
      await onQuickConfirm(t('taskQuickConfirmMessage'))
    } catch (error) {
      setMessage(formatRuntimeError(error, t('taskWorkspaceActionFailed')))
    } finally {
      setBusy(null)
      inFlight.current = false
    }
  }
  const normalizedRawReason =
    rawReason === 'execution_budget_exhausted' ||
    rawReason === 'duration_budget_exhausted' ||
    rawReason === 'turn_total_timeout'
      ? t('taskPresentation_execution_budget')
      : rawReason
  const legacyReason = normalizedRawReason &&
    !/\n|request_host_shell|SHA256|[a-f0-9]{48,}|(?:^|\s)\{|^[a-z0-9]+(?:_[a-z0-9]+)+$/i.test(normalizedRawReason.trim())
      ? redactRuntimeText(normalizedRawReason)
      : undefined
  const capability = pending.find(item => item.taskId === task.id && item.payload?.kind === 'capability_required')?.payload?.capability
  const reason = pending.some(isInline) || remainingAttention.some(item => item.kind === 'question' || item.kind === 'approval')
    ? undefined
    : isBudgetStopped
      ? t('taskBudgetPausedDetail')
      : task.status === 'waiting_user' && isExecutionGrantExpiredCapability(capability) && rawReason === capability.message
        ? t('capabilityExecutionGrantExpiredSummary')
        : activity?.presentation?.reason && (activity.presentation.reason === 'execution_failed' ? !legacyReason : (task.presentation || !legacyReason))
          ? t(taskReasonKey(activity.presentation.reason))
          : legacyReason
  const statusIcon = running ? <Loader2 className="h-4 w-4 animate-spin text-accent" /> : task.status === 'completed' ? <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" /> :
    isBudgetStopped ? <Clock className="h-4 w-4 text-amber-600 dark:text-amber-400" /> :
    taskNeedsAttention(task) ? <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" /> : <PauseCircle className="h-4 w-4 text-ds-muted" />
  const statusLabel = isBudgetStopped
    ? t('taskStatusBudgetPaused')
    : t(`taskRunStatus_${activity?.status ?? task.status}`)

  const run = async (action: TaskAction): Promise<void> => {
    if (disabled || inFlight.current) return
    inFlight.current = true
    setBusy(action)
    setMessage('')
    setAcknowledgement(undefined)
    const key = `${task.id}:${action}`
    const request = requests.current.get(key) ?? { expectedRevision: task.revision, idempotencyKey: crypto.randomUUID() }
    requests.current.set(key, request)
    try {
      const api = window.workwise
      if (action === 'extend_and_continue') {
        let targetRoot = group.root
        const budgetDoneKey = `${group.root.id}:${request.idempotencyKey}`
        if (!extendedBudgetKeys.current.has(budgetDoneKey)) {
          targetRoot = await api.extendTaskBudget(group.root.id, {
            expectedRevision: group.root.revision,
            idempotencyKey: `budget:${request.idempotencyKey}`,
            additionalExecutionMs: 600_000
          })
          extendedBudgetKeys.current.add(budgetDoneKey)
        }
        const continueReq = {
          expectedRevision: task.id === targetRoot.id ? targetRoot.revision : task.revision,
          idempotencyKey: `continue:${request.idempotencyKey}`
        }
        const result = await (targetRoot.status === 'paused' && task.id === targetRoot.id
          ? api.resumeTask(task.id, continueReq)
          : api.retryTask(group.root.id, continueReq))
        if (!result.capability) acknowledge(t('taskBudgetExtendAndContinueSubmitted'))
        if (result.turn && threadId) foregroundTaskArtifactPreview(threadId, result.task.id)
      } else if (action === 'resume' || action === 'retry') {
        const result = await (action === 'resume' ? api.resumeTask(task.id, request) : api.retryTask(task.id, request))
        if (!result.capability) acknowledge(t('taskWorkspaceResumeSubmitted'))
        if (result.turn && threadId) foregroundTaskArtifactPreview(threadId, result.task.id)
      } else if (action === 'pause') await api.pauseTask(task.id, request)
      else await api.cancelTask(task.id, request)
      requests.current.delete(key)
      await refreshTaskState()
    } catch (error) {
      if ((error as { status?: number })?.status === 409) requests.current.delete(key)
      setMessage(formatRuntimeError(error, t('taskWorkspaceActionFailed')))
      await refreshTaskState()
    } finally {
      setBusy(null)
      inFlight.current = false
    }
  }

  const openArtifact = async (owner: TaskRunV1, artifact: TaskRunV1['artifacts'][number]): Promise<void> => {
    setMessage('')
    try {
      if (/\.html?$/i.test(artifact.relativePath) && onOpenArtifact) await onOpenArtifact(owner, artifact)
      else if (
        owner.workspaceRoot &&
        artifact.storage !== 'task' &&
        /\.(?:pptx?|docx?|xlsx?|csv|rwsheet|pdf|md|markdown|txt|png|jpe?g|gif|webp|svg)$/i.test(artifact.relativePath)
      ) {
        previewWorkspaceFile({ path: artifact.relativePath, workspaceRoot: owner.workspaceRoot })
      } else {
        const result = artifact.absolutePath || artifact.storage === 'task'
          ? await window.workwise.openTaskArtifact({ taskId: owner.id, artifactId: artifact.id })
          : await window.workwise.openWorkspaceFile({ workspaceRoot: owner.workspaceRoot, path: artifact.relativePath })
        if (!result.ok) {
          const message = result.message?.trim()
          const safeMessage = message ? redactRuntimeText(message) : ''
          setMessage(safeMessage || t('taskWorkspaceActionFailed'))
        }
      }
    } catch { setMessage(t('taskWorkspaceActionFailed')) }
  }

  const onResolved = (notice?: string): void => {
    if (notice) acknowledge(notice)
    void refreshTaskState()
  }

  if (task.status === 'completed' && !artifacts.length && !legacyWorkerResponse && !notice && !answeredQuestions.length) {
    return <ConversationChecklistDetails checklist={checklist} />
  }

  return <section aria-label={showTitle ? taskDisplayTitle(group.root) : t('taskWorkspaceTitle')} className="min-w-0 text-ds-ink [&+section]:border-t [&+section]:border-ds-border-muted">
    <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 py-1">
      {showTitle ? <span className="min-w-0 truncate text-xs font-medium text-ds-ink">{taskDisplayTitle(group.root)}</span> : null}
      <span role="status" className={`inline-flex items-center gap-1.5 text-xs font-semibold ${isBudgetStopped ? 'text-amber-900 dark:text-amber-200' : ''}`}>
        <span aria-hidden="true">{statusIcon}</span>{statusLabel}
      </span>
      {running && activity?.phase ? <span className="text-xs text-ds-muted">{t(`taskActivity_${activity.phase}`)}</span> : null}
      {reason ? <span className="min-w-0 flex-1 break-words text-xs text-ds-muted">{reason}</span> : <span className="flex-1" />}
      {artifacts.length > 0 ? <button type="button" aria-expanded={resultsOpen} onClick={() => setResultsOpen(open => !open)} className={taskButtonClass}>{t('taskWorkspaceArtifactCount', { count: artifacts.length })}</button> : null}
      {canExtendBudget ? (
        <button
          type="button"
          disabled={disabled}
          onClick={() => void run('extend_and_continue')}
          className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-white transition hover:brightness-105 disabled:opacity-50"
        >
          <Play className="h-3 w-3 fill-current" />
          {t('taskBudgetExtendAndContinue')}
        </button>
      ) : null}
      {canQuickConfirm ? (
        <button
          type="button"
          data-testid="task-quick-confirm-btn"
          disabled={disabled}
          onClick={() => void handleQuickConfirm()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:brightness-105 disabled:opacity-50"
        >
          <Play className="h-3 w-3 fill-current" />
          {t('taskQuickConfirmAndContinue')}
        </button>
      ) : null}
      {canResume && !canExtendBudget && !canQuickConfirm ? <button type="button" disabled={disabled} onClick={() => void run('resume')} className={taskButtonClass}>{t('taskRunResume')}</button> : null}
      {canRetry && !canExtendBudget ? <button type="button" disabled={disabled} onClick={() => void run('retry')} className={taskButtonClass}>{t('taskRunRetry')}</button> : null}
      {canSupplement && onSupplement ? <button type="button" disabled={disabled} onClick={onSupplement} className={taskButtonClass}>{t('taskWorkspaceSupplement')}</button> : null}
      {canPickSource && onPickAttachments ? <button type="button" disabled={disabled} onClick={onPickAttachments} className={taskButtonClass}>{t('taskWorkspaceAttachmentPick')}</button> : null}
      {verify ? <button type="button" aria-expanded={verifyOpen} onClick={() => setVerifyOpen(open => !open)} className={taskButtonClass}>{t('taskEffectVerifyResult')}</button> : null}
      {canPause ? <button type="button" disabled={disabled} onClick={() => void run('pause')} className={taskButtonClass}>{t('taskWorkspacePause')}</button> : null}
      {!TERMINAL_STATUSES.has(task.status) ? <button type="button" disabled={disabled} onClick={() => void run('cancel')} className={taskButtonClass}>{t('taskRunCancel')}</button> : null}
    </div>
    {pausedQuestionToShow ? <div aria-label={t('taskRunPausedQuestionTitle')} className="min-w-0 space-y-0.5 pb-1 text-xs text-ds-muted">
      <p className="font-medium text-ds-ink">{t('taskRunPausedQuestionTitle')}</p>
      {pausedQuestionToShow.questions.map((question, index) => <p key={`${pausedQuestionToShow.requestId}:${index}`} className="break-words">{question}</p>)}
      <p role="status">{t('taskQuestionPausedReplyHint')}</p>
    </div> : null}
    {answeredQuestions.length > 0 ? <div aria-label={t('taskRunQuestionHistory')} className="space-y-0.5 pb-1 text-xs text-ds-muted">
      {answeredQuestions.map(item => <div key={item.requestId} className="min-w-0 break-words">
        <p><span className="font-medium">{t('taskRunQuestionLabel')}</span> {item.question}</p>
        <p><span className="font-medium">{t('taskRunAnswerLabel')}</span> {item.answer}</p>
      </div>)}
    </div> : null}
    {remainingAttention.length || resultsOpen || verifyOpen || legacyWorkerResponse ? <div className="space-y-1 pb-1">
      {remainingAttention.map(item => <TaskAttentionCard key={`${item.id}:${item.revision}`} item={item} ownerTask={members.find(owner => owner.id === item.taskId)}
        conversationThreadId={threadId ?? undefined} onResolved={onResolved} replyInComposer={canReplyInComposer}
        questionPaused={task.status === 'paused' && item.kind === 'question'} />)}
      {resultsOpen ? <ul className="space-y-1" aria-label={t('taskRunArtifacts')}>{artifacts.map(({ task: owner, artifact }) => <li key={`${owner.id}:${artifact.id}`} className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
        <button type="button" onClick={() => void openArtifact(owner, artifact)} className="inline-flex min-w-0 items-center gap-1.5 text-left text-accent hover:underline">
          <FileText className="h-3.5 w-3.5 shrink-0" /><span className="break-all">{artifact.relativePath.split(/[\\/]/).at(-1)}</span>
        </button>
        <span className="text-ds-muted">{t(taskArtifactValidationLabelKey(owner, artifact))}</span>
      </li>)}</ul> : null}
      {verify && verifyOpen ? <ConversationTaskVerification task={task} runtimeReady={runtimeReady} onNotice={setMessage} /> : null}
      {legacyWorkerResponse ? <details open className="text-xs text-ds-muted">
        <summary className="cursor-pointer py-1">{t('taskWorkspaceResult')}</summary>
        <AssistantMarkdown text={legacyWorkerResponse} streaming={false} workspaceRoot={task.workspaceRoot} restricted className="ds-markdown min-w-0 break-words text-sm text-ds-ink" />
      </details> : null}
    </div> : null}
    <ConversationChecklistDetails checklist={checklist} />
    {notice || live.error ? <p role="status" className="pb-1 text-xs text-ds-muted">{notice || t('taskRunUnavailable')}</p> : null}
  </section>
}

function CompletedTaskQuestionHistory({ task, runtimeReady }: { task: TaskRunV1; runtimeReady: boolean }): ReactElement | null {
  const { t } = useTranslation('common')
  const [history, setHistory] = useState<AnsweredTaskQuestion[]>([])

  useEffect(() => {
    if (!runtimeReady || typeof window.workwise?.runtimeRequest !== 'function' || typeof window.workwise.listTaskInputs !== 'function') return
    let active = true
    void window.workwise.listTaskInputs(task.id).then(async inputs => {
      if (!active) return
      if (!inputs.some(isTaskQuestionAnswer)) {
        setHistory([])
        return
      }
      const response = await window.workwise.runtimeRequest(`/v1/threads/${encodeURIComponent(task.threadId)}`, 'GET')
      if (active) setHistory(response.ok ? answeredQuestionsFromThread(JSON.parse(response.body), inputs) : [])
    }).catch(() => { if (active) setHistory([]) })
    return () => { active = false }
  }, [runtimeReady, task.id, task.revision, task.threadId])

  if (!history.length) return null
  return <div aria-label={t('taskRunQuestionHistory')} className="min-w-0 space-y-0.5 border-t border-ds-border-muted py-1 text-xs text-ds-muted">
    {history.map(item => <div key={item.requestId} className="min-w-0 break-words">
      <p><span className="font-medium">{t('taskRunQuestionLabel')}</span> {item.question}</p>
      <p><span className="font-medium">{t('taskRunAnswerLabel')}</span> {item.answer}</p>
    </div>)}
  </div>
}

function ConversationTaskVerification({ task, runtimeReady, onNotice }: { task: TaskRunV1; runtimeReady: boolean; onNotice: (message: string) => void }): ReactElement {
  const { t } = useTranslation('common')
  const [receipts, setReceipts] = useState<TaskOperationReceiptV1[]>([])
  const [error, setError] = useState(false)
  useEffect(() => {
    if (!runtimeReady) return
    let active = true
    void window.workwise.listTaskOperationReceipts(task.id).then(items => {
      if (active) { setReceipts(items); setError(false) }
    }).catch(() => { if (active) setError(true) })
    return () => { active = false }
  }, [runtimeReady, task.id, task.revision])
  const revision = (): RevisionRequest => ({ expectedRevision: task.revision, idempotencyKey: crypto.randomUUID() })
  return <>
    <TaskPublicQueryRecoveryCard task={task} runtimeReady={runtimeReady} onChanged={refreshTaskState} onNotice={onNotice} />
    {error ? <p role="status" className="text-xs text-ds-muted">{t('taskRunUnavailable')}</p> : null}
    <TaskExecutionEvidence task={task} relatedTasks={[task]} compact receipts={receipts} onVerify={async receipt => {
      const result = await window.workwise.verifyTaskOperationReceipt(task.id, receipt.id, revision())
      if (!result.browserReview) await refreshTaskState()
      return result
    }} onConfirmBrowser={async (receipt, reviewId, decision) => {
      const response = await window.workwise.runtimeRequest(`/v1/tasks/${encodeURIComponent(task.id)}/receipts/${encodeURIComponent(receipt.id)}/browser-confirm`, 'POST', JSON.stringify({ ...revision(), reviewId, decision }))
      if (!response.ok) return { taskId: task.id, receiptId: receipt.id, status: 'outcome_unknown', errorCode: 'browser_review_unavailable' }
      await refreshTaskState()
      return JSON.parse(response.body)
    }} />
  </>
}
