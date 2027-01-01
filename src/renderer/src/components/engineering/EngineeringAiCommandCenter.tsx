import { recordEngineeringJourneyFailure, recordEngineeringUsage } from './engineering-usage'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { AlertTriangle, ArrowUpRight, CheckCircle2, ChevronDown, Circle, ClipboardList, Compass, Eye, FileCheck2, FileText, Loader2, LocateFixed, MessageSquarePlus, PanelRightClose, Play, Plus, RefreshCw, Sparkles, Upload } from 'lucide-react'
import { scenarioCardsForTaskType } from './EngineeringSkillsPanel'
import { resolveClientEngineeringScenario } from './engineering-scenario-catalog'
import type { TaskRunStatus, TaskRunV1 } from '@shared/agent-workbench'
import appI18n from '../../i18n'
import { formatRuntimeError } from '../../lib/format-runtime-error'
import { previewWorkspaceFile } from '../../lib/workspace-file-preview'
import { extractSessionDeliverables, isSlideDeckTargetPath, slideDeckDisplayName } from '../../lib/session-deliverables'
import { surveyLegacyDiagnosticText, surveyRuntimeErrorText } from './survey-diagnostic-text'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import { useChatStore } from '../../store/chat-store'
import { hasPendingRuntimeWork } from '../../store/chat-store-runtime-helpers'
import { usePausedTaskQuestionRequestIds } from '../../store/task-live-store'
import { MessageTimeline } from '../chat/MessageTimeline'
import { ConversationChecklist } from '../chat/ConversationChecklist'
import { TaskRunStatusBar } from '../chat/TaskRunStatusBar'
import { activeConversationControls, composerReplyQuestion, stripHallucinatedRuntimeRecords } from '../chat/conversation-visibility'
import { extractPlanMetadataFromBlock } from '../../plan/plan-tool'
import { buildPlanBuildPrompt } from '../../plan/plan-prompts'
import { EngineeringComposer } from './EngineeringComposer'
import { EngineeringPlanConfirmDialog } from './EngineeringPlanConfirmDialog'
import { composerReasoningEffortRequestValue } from '../chat/FloatingComposerModelPicker'
import { EngineeringProjectSuggestions } from './EngineeringProjectSuggestions'
import { surveyNetworkTypeLabel } from './engineering-task-types'
import { engineeringProfessionalAnswerText, engineeringProfessionalStepText, engineeringProfessionalText } from './engineering-professional-text'
import { prepareEngineeringQuestion, useEngineeringConversationDrafts, type LiveProjectViewState } from './engineering-conversation-drafts'
import { setPreferredEngineeringThreadId } from './engineering-project-navigation'
import { evidenceCardNavigationTarget, planStepNavigationTarget, surveyNavigationTarget, type EngineeringEvidenceNavigationTarget, type EngineeringNavigationContext } from './engineering-evidence-navigation'
import type { ControlPackageView } from './control-network-workbench-parts'

type Project = { id: string; name: string; taskType?: string; taskContext?: { scenarioId?: string; surveyTier?: string; standard?: string }; monitoringType: string; unit: string; revision: number; reportPeriod: { start?: string; end?: string } }
type Dataset = { sourceFileName: string; observationCount: number; status: string; findings: Array<{ severity: 'blocking' | 'warning' | 'info'; status: string }> }
type Analysis = { results: Array<{ thresholdStatus: string; anomaly: boolean }>; algorithmVersion: string }
type EvidenceCard = { id: string; kind: string; title: string; summary: string; sourceHash?: string; locator?: string }
type AiPlan = {
  id: string; projectId: string; contextHash: string; revision: number; goal: string; status: string; taskId?: string; executionTurnId?: string
  steps: Array<{ id: string; title: string; tool: string; risk: string; approval: string; parameters?: Record<string, unknown>; parameterBindings?: Array<{ parameter: string; stepId: string; output: string; asArray?: boolean }>; expectedOutputs?: string[]; reversibility?: string }>
  approval?: { token: string; stepIds: string[]; expiresAt: string }
  execution?: { complete: boolean; completedStepIds: string[]; pendingStepIds: string[] }
  parameterIssues?: Array<{ stepId: string; code: 'review-details' | 'invalid-binding' | 'invalid-parameters'; fields: string[] }>
}
type Props = {
  workspaceRoot: string; runtimeReady: boolean; project: Project | null; dataset: Dataset | null; analysis: Analysis | null
  controlPackage?: ControlPackageView | null
  liveViewState?: LiveProjectViewState | null
  latestRun?: { id: string; status: string } | null
  compact?: boolean
  onCreateProject: () => void; onImportData: () => void
  onSurveyFiles: (files: File[]) => void
  onOpenTab: (tab: 'project' | 'data' | 'quality' | 'survey' | 'analysis' | 'deliverables' | 'review' | 'skills') => void
  onRefresh: () => void
  onExecutionSettled?: () => void
  onCollapse?: () => void
  navigationContext?: EngineeringNavigationContext | null
  onNavigateEvidence?: (target: EngineeringEvidenceNavigationTarget) => void
}
type Translate = (key: string, options?: Record<string, unknown>) => string
type PlanStep = { title: string; detail: string; state: 'ready' | 'active' | 'done' | 'blocked'; tool?: string }
type SessionResourceState = { status: 'idle' | 'loading' | 'ready' | 'empty' | 'error'; error?: string }

const IDLE_RESOURCE_STATE: SessionResourceState = { status: 'idle' }

function readRuntimeMessage(body: string, fallback: string): string {
  return body.trim() || fallback
}
function phaseLabel(status: string, t: Translate): string {
  const keys: Record<string, string> = {
    draft: 'engineeringStatusDraft', validating: 'engineeringStatusValidating', approved: 'engineeringStatusApproved', awaiting_approval: 'engineeringStatusAwaitingApproval',
    started: 'engineeringStatusStarted', queued: 'engineeringStatusQueued', running: 'engineeringStatusRunning', retrying: 'engineeringStatusRetrying',
    waiting_user: 'engineeringStatusWaitingUser', waiting_approval: 'engineeringStatusWaitingApproval', stalled: 'engineeringStatusStalled',
    needs_attention: 'engineeringStatusNeedsAttention', stale: 'engineeringStatusStale', completed: 'engineeringStatusCompleted', failed: 'engineeringStatusFailed', cancelled: 'engineeringStatusCancelled'
  }
  return keys[status] ? t(keys[status]) : t('engineeringStatusProcessing')
}
function hasCompleteExecutionEvidence(plan: AiPlan): boolean {
  return plan.execution?.complete === true && plan.execution.pendingStepIds.length === 0
    && plan.steps.length > 0 && plan.steps.every(step => plan.execution?.completedStepIds.includes(step.id))
}

export function projectAiPlanStatus(plan: AiPlan, taskStatus?: TaskRunStatus): string {
  if (['needs_attention', 'stale'].includes(plan.status)) return plan.status
  const status = taskStatus ?? plan.status
  return status === 'completed' && !hasCompleteExecutionEvidence(plan) ? 'needs_attention' : status
}

export function projectAiPlanSteps(plan: AiPlan, taskStatus?: TaskRunStatus, t?: Translate): PlanStep[] {
  const status = projectAiPlanStatus(plan, taskStatus)
  const blocked = ['stalled', 'waiting_user', 'waiting_approval', 'failed', 'cancelled', 'needs_attention', 'stale'].includes(status)
  const translate = t ?? appI18n.t.bind(appI18n)
  return plan.steps.map((step) => ({
    title: step.title,
    detail: `${step.risk === 'read' ? translate('engineeringRiskRead') : translate('engineeringRiskApproval')} · ${step.approval === 'approved' ? translate('engineeringApproved') : translate('engineeringPendingApproval')}`,
    state: plan.execution?.completedStepIds.includes(step.id) ? 'done' : blocked ? 'blocked' : 'ready'
  }))
}

export function EngineeringAiCommandCenter({ workspaceRoot, runtimeReady, project, dataset, controlPackage = null, liveViewState = null, compact = false, onCreateProject, onImportData, onSurveyFiles, onOpenTab, onRefresh, onExecutionSettled, onCollapse, navigationContext, onNavigateEvidence }: Props): ReactElement {
  const { t, i18n } = useTranslation('common')
  const isZh = i18n.language.startsWith('zh')
  const { activeThreadId, threads, blocks, liveReasoning, liveAssistant, busy, runtimeConnection, error, lastSeq, refreshThreads, selectThread, createEngineeringProjectThread, sendMessage, probeRuntime, openSettings } = useChatStore(useShallow((state) => ({
    activeThreadId: state.activeThreadId, threads: state.threads, blocks: state.blocks,
    liveReasoning: state.liveReasoning, liveAssistant: state.liveAssistant, busy: state.busy,
    runtimeConnection: state.runtimeConnection, error: state.error, lastSeq: state.lastSeq,
    refreshThreads: state.refreshThreads, selectThread: state.selectThread,
    createEngineeringProjectThread: state.createEngineeringProjectThread,
    sendMessage: state.sendMessage,
    probeRuntime: state.probeRuntime,
    openSettings: state.openSettings
  })))
  const [creatingNewThread, setCreatingNewThread] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [evidenceCards, setEvidenceCards] = useState<EvidenceCard[]>([])
  const [aiPlan, setAiPlan] = useState<AiPlan | null>(null)
  const [planThreadId, setPlanThreadId] = useState<string | null>(null)
  const [planHistory, setPlanHistory] = useState<Array<{ id: string; goal: string; createdAt: string }>>([])
  const [planSelection, setPlanSelection] = useState<{ scope: string; id: string } | null>(null)
  const [taskRun, setTaskRun] = useState<TaskRunV1 | null>(null)
  const [planReadState, setPlanReadState] = useState<SessionResourceState>(IDLE_RESOURCE_STATE)
  const [evidenceReadState, setEvidenceReadState] = useState<SessionResourceState>(IDLE_RESOURCE_STATE)
  const [sessionReadRevision, setSessionReadRevision] = useState(0)
  const [planBusy, setPlanBusy] = useState(false)
  // Keep the execution protocol out of the default work surface. Users can
  // expand the plan when they need to inspect or approve technical details.
  const [expandedPlanId, setExpandedPlanId] = useState<string | null>(null)
  const [approvedSteps, setApprovedSteps] = useState<string[]>([])
  const [batchConfirmOpen, setBatchConfirmOpen] = useState(false)
  const projectId = project?.id ?? ''
  const computationTab = dataset || project?.taskType === 'deformation' ? 'analysis' : 'survey'
  const computationLabel = computationTab === 'analysis' ? 'engineeringTabAnalysis' : 'engineeringTabSurvey'
  const selectedEvidence = useEngineeringConversationDrafts(state => state.drafts[JSON.stringify([workspaceRoot, projectId])]?.evidenceContext)
  const reasoningEffort = useEngineeringConversationDrafts(
    state => state.drafts[JSON.stringify([workspaceRoot, projectId])]?.reasoningEffort ?? 'medium'
  )
  const selectedTarget = navigationContext && selectedEvidence ? surveyNavigationTarget(navigationContext, selectedEvidence) : null
  const navigationButton = (target: EngineeringEvidenceNavigationTarget | null): ReactElement => <button type="button" disabled={!target || !onNavigateEvidence} title={t(target ? 'engineeringOpenEvidence' : 'engineeringEvidenceUnavailable')} onClick={() => { if (target) onNavigateEvidence?.(target) }} className="mt-1 inline-flex min-h-8 items-center gap-1.5 text-[11px] text-accent disabled:text-ds-muted disabled:opacity-60"><LocateFixed className="h-3.5 w-3.5" />{t('engineeringOpenEvidence')}</button>
  const connected = runtimeReady && runtimeConnection === 'ready'
  const connectionMessage = runtimeReady ? t('engineeringConversationNotReady') : t('engineeringRuntimeNotConnected')
  const activeThread = threads.find((thread) => thread.id === activeThreadId)
  const engineeringThreadActive = Boolean(activeThread && project && activeThread.domain === 'engineering' && activeThread.projectId === project.id && activeThread.workspace === workspaceRoot)
  const projectThreads = project
    ? threads
        .filter(
          (thread) =>
            thread.domain === 'engineering' &&
            thread.projectId === project.id &&
            thread.archived !== true &&
            (!workspaceRoot || thread.workspace === workspaceRoot)
        )
        .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
    : []
  const effectiveTaskType =
    controlPackage || (!dataset && (navigationContext?.networks?.length ?? 0) > 0)
      ? 'control-network'
      : liveViewState?.taskType ?? project?.taskType
  const handleStartFreshProjectThread = async (): Promise<void> => {
    if (!connected || !project || busy || creatingNewThread || typeof createEngineeringProjectThread !== 'function') return
    setCreatingNewThread(true)
    setNotice(null)
    try {
      await createEngineeringProjectThread(project.id, workspaceRoot, `Survey AI · ${project.name}`)
    } finally {
      setCreatingNewThread(false)
    }
  }
  const handleSwitchProjectThread = async (nextThreadId: string): Promise<void> => {
    if (!project || !nextThreadId || nextThreadId === activeThreadId) return
    setPreferredEngineeringThreadId(project.id, nextThreadId)
    await selectThread(nextThreadId)
  }
  const refreshedPackageToolIdsRef = useRef(new Set<string>())
  useEffect(() => {
    if (!engineeringThreadActive) return
    const REFRESH_TOOLS = [
      'survey_configure_control_package',
      'monitoring_remap_and_analyze',
      'engineering_run_special_analysis',
      'monitoring_import_dataset',
      'monitoring_validate_dataset',
      'monitoring_analyze',
      'monitoring_merge_datasets',
      'survey_run_adjustment',
      'survey_validate_network'
    ]
    let triggered = false
    for (const block of blocks) {
      if (block.kind !== 'tool' || block.status === 'running') continue
      const toolName =
        typeof block.meta?.toolName === 'string'
          ? block.meta.toolName.toLowerCase()
          : ''
      const summaryLower = block.summary.toLowerCase()
      if (
        REFRESH_TOOLS.some((name) => toolName === name || summaryLower.includes(name)) &&
        !refreshedPackageToolIdsRef.current.has(block.id)
      ) {
        refreshedPackageToolIdsRef.current.add(block.id)
        triggered = true
      }
    }
    if (triggered) onRefresh()
  }, [blocks, engineeringThreadActive, onRefresh])
  // Unified Agent Harness parity with Code chat: preserve full timeline blocks
  // (user, assistant, reasoning, tool calls, approvals, user_input questions,
  // reviews, UI blocks) and live streaming reasoning/output so the surveyor can
  // observe every tool action, file read/write, and reasoning step in real time.
  const timelineBlocks = useMemo(
    () => (engineeringThreadActive ? blocks : []),
    [blocks, engineeringThreadActive]
  )
  const conversationControls = useMemo(
    () => activeConversationControls(timelineBlocks),
    [timelineBlocks]
  )
  const replyQuestion = useMemo(
    () => composerReplyQuestion(conversationControls),
    [conversationControls]
  )
  const timelineThreadId = engineeringThreadActive ? activeThreadId : null
  const pausedTaskQuestionRequestIds = usePausedTaskQuestionRequestIds(timelineThreadId)
  const timelineMessageIds = useMemo(
    () => new Set(timelineBlocks.map((block) => block.id)),
    [timelineBlocks]
  )
  const hasTaskStatusBridge =
    typeof window !== 'undefined' &&
    typeof window.workwise?.listTaskPage === 'function' &&
    typeof window.workwise?.onSseEvent === 'function' &&
    typeof window.workwise?.onSseEnd === 'function' &&
    typeof window.workwise?.onSseError === 'function'
  const timelineLiveReasoning = engineeringThreadActive ? liveReasoning : ''
  const timelineLiveAssistant = useMemo(
    () => (engineeringThreadActive ? stripHallucinatedRuntimeRecords(liveAssistant) : ''),
    [engineeringThreadActive, liveAssistant]
  )
  const conversationActive =
    busy ||
    Boolean(timelineLiveAssistant.trim()) ||
    Boolean(timelineLiveReasoning.trim()) ||
    timelineBlocks.some(hasPendingRuntimeWork)
  const sessionDeliverables = engineeringThreadActive
    ? extractSessionDeliverables({
        blocks,
        tasks: taskRun && Array.isArray(taskRun.artifacts) ? [taskRun] : [],
        threadId: timelineThreadId,
        workspaceRoot
      }).deliverables
    : []
  const refreshRef = useRef(onExecutionSettled ?? onRefresh)
  refreshRef.current = onExecutionSettled ?? onRefresh
  const refreshedExecutions = useRef(new Set<string>())
  const sessionReadRequest = useRef(0)
  const notifyExecutionSettled = useCallback((plan: AiPlan, status: string): void => {
    if (!timelineThreadId || plan.projectId !== projectId || !['completed', 'failed', 'cancelled', 'needs_attention', 'stalled', 'waiting_user', 'waiting_approval'].includes(status)) return
    const key = JSON.stringify([workspaceRoot, projectId, timelineThreadId, plan.id, plan.executionTurnId ?? plan.taskId, status])
    if (refreshedExecutions.current.has(key)) return
    refreshedExecutions.current.add(key)
    refreshRef.current()
  }, [workspaceRoot, projectId, timelineThreadId])
  const timelineHasActivity = timelineBlocks.length > 0 || (engineeringThreadActive && (busy || Boolean(timelineLiveAssistant) || Boolean(timelineLiveReasoning)))
  const scopedPlan = aiPlan?.projectId === projectId && planThreadId === timelineThreadId ? aiPlan : null
  const scopedPlanKey = scopedPlan ? JSON.stringify([workspaceRoot, projectId, timelineThreadId, scopedPlan.id]) : ''
  const showPlan = Boolean(scopedPlanKey && expandedPlanId === scopedPlanKey)
  // Plan goals come from the model and can contain protocol identifiers or
  // code-like labels. Keep the raw goal for runtime requests, but render only
  // its survey-facing wording in the work surface.
  const displayPlanGoal = scopedPlan
    ? engineeringProfessionalAnswerText(scopedPlan.goal, i18n.language) || t('engineeringPlanCurrentInputs')
    : ''
  const actionScope = JSON.stringify([workspaceRoot, projectId, timelineThreadId])
  const selectedPlanId = planSelection?.scope === actionScope ? planSelection.id : ''
  const actionScopeRef = useRef(actionScope)
  actionScopeRef.current = actionScope
  const currentPlanRef = useRef(scopedPlan)
  currentPlanRef.current = scopedPlan
  const resumeInFlight = useRef<string | null>(null)
  const latestPlanMeta = useMemo(() => {
    for (let i = timelineBlocks.length - 1; i >= 0; i -= 1) {
      const block = timelineBlocks[i]
      if (block.kind !== 'tool' || block.status !== 'success') continue
      const meta = extractPlanMetadataFromBlock(block)
      if (meta) return meta
    }
    return null
  }, [timelineBlocks])
  const handleOpenPlanInEngineering = useCallback((): void => {
    if (latestPlanMeta?.relativePath) {
      previewWorkspaceFile({ workspaceRoot, path: latestPlanMeta.relativePath })
      return
    }
    if (scopedPlanKey) {
      setExpandedPlanId(scopedPlanKey)
    }
  }, [latestPlanMeta, scopedPlanKey, workspaceRoot])
  const handleBuildPlanInEngineering = useCallback((): void => {
    if (!connected || !engineeringThreadActive || busy || typeof sendMessage !== 'function') return
    useEngineeringConversationDrafts.getState().update(JSON.stringify([workspaceRoot, projectId]), (draft) => ({
      ...draft,
      mode: 'agent'
    }))
    const planPath = latestPlanMeta?.relativePath
    const prompt = planPath
      ? buildPlanBuildPrompt(planPath)
      : isZh
        ? '请立即按刚才确认的方案开始执行并落盘交付成果。'
        : 'Proceed with executing the agreed plan and generating deliverables.'
    void sendMessage(prompt, 'agent', {
      displayText: isZh ? '开始按计划执行' : 'Build plan',
      reasoningEffort: composerReasoningEffortRequestValue(reasoningEffort)
    })
  }, [busy, connected, engineeringThreadActive, isZh, latestPlanMeta, projectId, reasoningEffort, sendMessage, workspaceRoot])
  const handleRequestCitationFixInEngineering = useCallback(
    (prompt: string): void => {
      if (!connected || !engineeringThreadActive || busy || typeof sendMessage !== 'function') return
      void sendMessage(prompt, 'agent', {
        ...(timelineThreadId ? { threadId: timelineThreadId } : {}),
        displayText: isZh ? '按现行工程规范修正上一条回答' : 'Revise previous answer to current standards',
        reasoningEffort: composerReasoningEffortRequestValue(reasoningEffort)
      })
    },
    [busy, connected, engineeringThreadActive, isZh, reasoningEffort, sendMessage, timelineThreadId]
  )
  const setGoal = (input: string): void => useEngineeringConversationDrafts.getState().update(JSON.stringify([workspaceRoot, projectId]), (draft) => ({ ...draft, input }))

  useEffect(() => {
    setNotice(null); setAiPlan(null); setPlanThreadId(null); setTaskRun(null); setEvidenceCards([]); setPlanBusy(false); setPlanHistory([]); setPlanSelection(null)
    setPlanReadState(IDLE_RESOURCE_STATE); setEvidenceReadState(IDLE_RESOURCE_STATE); setExpandedPlanId(null)
  }, [workspaceRoot, projectId, activeThreadId])
  useEffect(() => { setExpandedPlanId(null) }, [actionScope, scopedPlan?.id])
  useEffect(() => { setApprovedSteps([]) }, [scopedPlan?.id, scopedPlan?.revision])
  useEffect(() => {
    let cancelled = false
    const requestId = ++sessionReadRequest.current
    const isCurrent = (): boolean => !cancelled && sessionReadRequest.current === requestId
    if (!connected || !projectId || !timelineThreadId || busy) return
    const query = new URLSearchParams({ threadId: timelineThreadId, projectId })
    if (selectedPlanId) query.set('planId', selectedPlanId)
    setPlanReadState({ status: 'loading' })
    setEvidenceReadState({ status: 'loading' })
    void rendererRuntimeClient.runtimeRequest(`/v1/engineering/ai/plans?${query.toString()}`).then((response) => {
      if (!isCurrent()) return
      if (response.status === 404) { setAiPlan(null); setPlanReadState({ status: 'empty' }); return }
      if (!response.ok) throw new Error(readRuntimeMessage(response.body, t('engineeringPlanReadFailed')))
      try {
        const parsed = JSON.parse(response.body) as { plan: AiPlan | null; approval?: AiPlan['approval']; history?: typeof planHistory }
        if (!parsed.plan) { setAiPlan(null); setPlanReadState({ status: 'empty' }); return }
        if (parsed.plan.projectId !== projectId || (selectedPlanId && parsed.plan.id !== selectedPlanId)) throw new Error('engineering plan scope mismatch')
        setAiPlan({ ...parsed.plan, approval: parsed.approval })
        setPlanHistory(parsed.history ?? [])
        setPlanThreadId(timelineThreadId)
        setPlanReadState({ status: 'ready' })
        notifyExecutionSettled(parsed.plan, parsed.plan.status)
      } catch { throw new Error(t('engineeringNoticePlanUnreadable')) }
    }).catch((cause) => {
      // The compact survey surface needs an actionable state, not the raw
      // response body. Keep implementation details in logs/advanced tracing.
      void cause
      if (isCurrent()) setPlanReadState({ status: 'error', error: t('engineeringPlanReadFailed') })
    })
    void rendererRuntimeClient.runtimeRequest(`/v1/engineering/ai/evidence/${encodeURIComponent(projectId)}`).then((response) => {
      if (!isCurrent()) return
      if (!response.ok) throw new Error(readRuntimeMessage(response.body, t('engineeringEvidenceReadFailed')))
      try {
        const cards = (JSON.parse(response.body) as { cards?: EvidenceCard[] }).cards ?? []
        setEvidenceCards(cards)
        setEvidenceReadState({ status: cards.length ? 'ready' : 'empty' })
      } catch { throw new Error(t('engineeringEvidenceReadFailed')) }
    }).catch((cause) => {
      // Do not concatenate route names, response JSON, or internal error codes
      // into the user-facing session notice.
      void cause
      if (isCurrent()) setEvidenceReadState({ status: 'error', error: t('engineeringEvidenceReadFailed') })
    })
    return () => { cancelled = true }
  }, [busy, connected, lastSeq, projectId, sessionReadRevision, timelineThreadId, selectedPlanId, t, notifyExecutionSettled])

  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    if (!connected || !scopedPlan?.taskId) return
    const taskId = scopedPlan.taskId
    const poll = async (): Promise<void> => {
      try {
        const next = await window.workwise.getTaskRun(taskId)
        if (cancelled) return
        setTaskRun(next)
        if (next?.id === taskId) notifyExecutionSettled(scopedPlan, next.status)
        if (next && ['queued', 'running', 'retrying'].includes(next.status)) timer = setTimeout(() => void poll(), 1_000)
      } catch { if (!cancelled) setTaskRun(null) }
    }
    void poll()
    return () => { cancelled = true; clearTimeout(timer) }
  }, [connected, scopedPlan, busy, notifyExecutionSettled])

  const requiresSeparateConfirmation = (step: AiPlan['steps'][number]): boolean => step.risk !== 'read'
    && (!compact || !['write', 'export'].includes(step.risk) || !['revisioned-write', 'append-only'].includes(step.reversibility ?? ''))

  const approveAndStartPlan = async (autoApproveAll = false): Promise<void> => {
    if (!scopedPlan || scopedPlan.parameterIssues?.length || !scopedPlan.steps.every(step => step.parameters && step.parameterBindings && step.expectedOutputs?.length && step.reversibility) || !connected || !engineeringThreadActive || busy || planBusy) return
    recordEngineeringUsage('primaryActions')
    setPlanBusy(true); setNotice(null)
    const selection = { model: useChatStore.getState().composerModel || undefined, providerId: useChatStore.getState().composerProviderId, reasoningEffort: composerReasoningEffortRequestValue(reasoningEffort) }
    try {
      let approved = scopedPlan
      if (scopedPlan.status === 'awaiting_approval') {
        const effectiveApproved = autoApproveAll ? scopedPlan.steps.map(step => step.id) : approvedSteps
        if (autoApproveAll) setApprovedSteps(effectiveApproved)
        if (!scopedPlan.approval || scopedPlan.steps.some((step) => requiresSeparateConfirmation(step) && !effectiveApproved.includes(step.id))) return
        const response = await rendererRuntimeClient.runtimeRequest(`/v1/engineering/ai/plans/${encodeURIComponent(scopedPlan.id)}/approve`, 'POST', JSON.stringify({ expectedRevision: scopedPlan.revision, contextHash: scopedPlan.contextHash, stepIds: scopedPlan.approval.stepIds, token: scopedPlan.approval.token, idempotencyKey: `engineering-approve-${crypto.randomUUID()}` }))
        if (!response.ok) throw new Error(readRuntimeMessage(response.body, t('engineeringNoticeApprovalFailed')))
        approved = JSON.parse(response.body) as AiPlan
        setAiPlan(approved)
      }
      const response = await rendererRuntimeClient.runtimeRequest(`/v1/engineering/ai/plans/${encodeURIComponent(approved.id)}/start`, 'POST', JSON.stringify({ expectedRevision: approved.revision, contextHash: approved.contextHash, ...selection, idempotencyKey: `engineering-start-${crypto.randomUUID()}` }))
      if (!response.ok) throw new Error(readRuntimeMessage(response.body, t('engineeringNoticeStartFailed')))
      setAiPlan((JSON.parse(response.body) as { plan: AiPlan }).plan)
      await refreshThreads()
      if (useChatStore.getState().activeThreadId === timelineThreadId && timelineThreadId) await selectThread(timelineThreadId)
      onRefresh()
    } catch (cause) { recordEngineeringJourneyFailure(); setNotice(engineeringProfessionalText(formatRuntimeError(cause, t('engineeringNoticeStartFailed')))) } finally { setPlanBusy(false) }
  }
  const resumeExecutionPlan = async (): Promise<void> => {
    if (!canResumePlan || !scopedPlan || !timelineThreadId || planBusy || resumeInFlight.current === actionScope) return
    const capturedScope = actionScope
    const capturedPlan = scopedPlan
    const capturedThreadId = timelineThreadId
    const selection = { model: useChatStore.getState().composerModel || undefined, providerId: useChatStore.getState().composerProviderId, reasoningEffort: composerReasoningEffortRequestValue(reasoningEffort) }
    const isCurrent = (): boolean => actionScopeRef.current === capturedScope && useChatStore.getState().activeThreadId === capturedThreadId
      && currentPlanRef.current?.id === capturedPlan.id && currentPlanRef.current?.taskId === capturedPlan.taskId
    if (!isCurrent()) return
    recordEngineeringUsage('recoveryAttempts')
    resumeInFlight.current = capturedScope
    setPlanBusy(true); setNotice(null)
    try {
      const response = await rendererRuntimeClient.runtimeRequest(`/v1/engineering/ai/plans/${encodeURIComponent(capturedPlan.id)}/resume`, 'POST', JSON.stringify({ expectedRevision: capturedPlan.revision, contextHash: capturedPlan.contextHash, ...selection, idempotencyKey: `engineering-resume-${crypto.randomUUID()}` }))
      if (!isCurrent() || currentPlanRef.current?.revision !== capturedPlan.revision) return
      if (!response.ok) throw new Error(readRuntimeMessage(response.body, t('engineeringNoticeResumeFailed')))
      const resumed = (JSON.parse(response.body) as { plan: AiPlan }).plan
      if (resumed.id !== capturedPlan.id || resumed.projectId !== capturedPlan.projectId || resumed.taskId !== capturedPlan.taskId || !Number.isSafeInteger(resumed.revision) || resumed.revision <= capturedPlan.revision) throw new Error('engineering resume response binding mismatch')
      recordEngineeringUsage('recoverySuccesses')
      setAiPlan(resumed); setTaskRun(null)
      await refreshThreads()
      if (!isCurrent()) return
      await selectThread(capturedThreadId)
      if (!isCurrent()) return
      onRefresh()
    } catch (cause) {
      if (isCurrent()) { recordEngineeringJourneyFailure(); setNotice(engineeringProfessionalText(formatRuntimeError(cause, t('engineeringNoticeResumeFailed')))) }
    } finally {
      if (resumeInFlight.current === capturedScope) {
        resumeInFlight.current = null
        if (actionScopeRef.current === capturedScope) setPlanBusy(false)
      }
    }
  }
  const replanStalePlan = async (): Promise<void> => {
    if (!scopedPlan || !canReplan || !connected || !engineeringThreadActive || !timelineThreadId || busy || planBusy) return
    setPlanBusy(true); setNotice(null)
    try {
      const response = await rendererRuntimeClient.runtimeRequest('/v1/engineering/ai/plans', 'POST', JSON.stringify({
        threadId: timelineThreadId,
        projectId,
        goal: scopedPlan.goal,
        replanOf: scopedPlan.id,
        idempotencyKey: `engineering-replan-${scopedPlan.id}-${crypto.randomUUID()}`
      }))
      if (!response.ok) throw new Error(readRuntimeMessage(response.body, t('engineeringNoticeReplanFailed')))
      const parsed = JSON.parse(response.body) as { plan: AiPlan; approval?: AiPlan['approval'] }
      setAiPlan({ ...parsed.plan, approval: parsed.approval })
      setTaskRun(null)
      setPlanReadState({ status: 'ready' })
      await refreshThreads()
      if (useChatStore.getState().activeThreadId === timelineThreadId) await selectThread(timelineThreadId)
      onRefresh()
    } catch (cause) { setNotice(engineeringProfessionalText(formatRuntimeError(cause, t('engineeringNoticeReplanFailed')))) } finally { setPlanBusy(false) }
  }
  const retryRuntime = useCallback((): void => { void probeRuntime('user') }, [probeRuntime])
  const retrySessionRead = useCallback((): void => { setSessionReadRevision((revision) => revision + 1) }, [])
  const scopedTaskStatus = taskRun?.id === scopedPlan?.taskId ? taskRun?.status : undefined
  const planStatus = scopedPlan ? projectAiPlanStatus(scopedPlan, scopedTaskStatus) : undefined
  const taskDiagnostic = taskRun?.id === scopedPlan?.taskId && taskRun?.threadId === timelineThreadId
    ? ['stalled', 'failed', 'cancelled'].includes(taskRun?.status ?? '')
      ? taskRun?.stalledReason || taskRun?.waitingReason
      : ['waiting_user', 'waiting_approval'].includes(taskRun?.status ?? '')
        ? taskRun?.waitingReason || taskRun?.stalledReason
        : undefined
    : undefined
  const needsExecutionAttention = Boolean(taskDiagnostic) || ['needs_attention', 'stalled', 'waiting_user', 'waiting_approval'].includes(planStatus ?? '')
  const planSteps = scopedPlan ? projectAiPlanSteps(scopedPlan, scopedTaskStatus, t) : []
  const completedStepCount = planSteps.filter(step => step.state === 'done').length
  const parameterIssues = scopedPlan?.parameterIssues ?? []
  const compactPlanTarget = navigationContext && scopedPlan
    ? scopedPlan.steps.map((step) => planStepNavigationTarget(navigationContext, scopedPlan.projectId, step)).find((target): target is EngineeringEvidenceNavigationTarget => Boolean(target)) ?? null
    : null
  const planReviewComplete = !parameterIssues.length && scopedPlan?.steps.every(step => step.parameters && step.parameterBindings && step.expectedOutputs?.length && step.reversibility)
  const executionAttempted = Boolean(scopedPlan?.taskId || scopedPlan?.executionTurnId || ['started', 'running', 'queued', 'completed', 'failed', 'cancelled'].includes(scopedPlan?.status ?? ''))
  const pendingPlanStepTitle = scopedPlan?.steps.find(step => !scopedPlan.execution?.completedStepIds.includes(step.id))?.title
  const displayPendingPlanStepTitle = pendingPlanStepTitle === undefined ? '' : (() => {
    const professionalText = surveyLegacyDiagnosticText(pendingPlanStepTitle, i18n.language)
    return professionalText !== pendingPlanStepTitle
      ? engineeringProfessionalText(professionalText, i18n.language)
      : engineeringProfessionalStepText(pendingPlanStepTitle, i18n.language)
  })()
  const canResumePlan = Boolean(connected && engineeringThreadActive && !busy && scopedPlan && planReviewComplete
    && ['started', 'running', 'queued', 'needs_attention'].includes(scopedPlan.status)
    && taskRun?.id === scopedPlan.taskId && taskRun?.threadId === timelineThreadId
    && ['stalled', 'waiting_user', 'waiting_approval'].includes(taskRun?.status ?? '')
    && scopedPlan.execution && !scopedPlan.execution.complete && scopedPlan.execution.pendingStepIds.length > 0
    && scopedPlan.steps.every(step => step.approval === 'approved'))
  const canReplan = Boolean(scopedPlan && !canResumePlan && !parameterIssues.length && (!planReviewComplete || ['stale', 'needs_attention'].includes(planStatus ?? scopedPlan.status)
    || (taskRun?.id === scopedPlan.taskId && taskRun?.threadId === timelineThreadId && ['failed', 'cancelled'].includes(taskRun?.status ?? ''))))
  const needsApproval = scopedPlan?.status === 'awaiting_approval' && planReviewComplete
  const riskConfirmed = scopedPlan?.steps.every((step) => !requiresSeparateConfirmation(step) || approvedSteps.includes(step.id))
  // Resource errors are intentionally reduced to the affected professional
  // section. The raw runtime response may contain route names or internal
  // scope identifiers and does not belong in the survey work surface.
  const sessionReadErrors = [
    planReadState.error ? t('engineeringPlanReadFailed') : '',
    evidenceReadState.error ? t('engineeringEvidenceReadFailed') : ''
  ].filter(Boolean)
  const sessionReadLoading = planReadState.status === 'loading' || evidenceReadState.status === 'loading'
  const sessionReadSettled = [planReadState.status, evidenceReadState.status].some((status) => status === 'ready' || status === 'empty')
  const sessionReadStatus = sessionReadErrors.length === 2 ? 'error' : sessionReadErrors.length || (sessionReadLoading && sessionReadSettled) ? 'partial' : sessionReadLoading ? 'loading' : 'ready'
  const sessionReadMessage = sessionReadStatus === 'loading'
    ? t('engineeringSessionLoading')
    : sessionReadStatus === 'partial'
      ? sessionReadErrors.length ? t('engineeringSessionPartialError', { detail: sessionReadErrors.join('；') }) : t('engineeringSessionPartialLoading')
      : sessionReadStatus === 'error' ? t('engineeringSessionReadError', { detail: sessionReadErrors.join('；') }) : ''
  const iconButton = 'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink disabled:opacity-50'

  const resolvedScenario = useMemo(
    () =>
      project
        ? resolveClientEngineeringScenario({
            name: project.name,
            taskType: project.taskType,
            monitoringType: project.monitoringType,
            taskContext: project.taskContext ?? (liveViewState?.scenarioId ? { scenarioId: liveViewState.scenarioId } : undefined),
            hasControlPackage: Boolean(controlPackage),
            hasDatasets: Boolean(dataset),
            planeGradePreset: controlPackage?.planeGradePreset ?? controlPackage?.tolerancePreset ?? null,
            heightGradePreset: controlPackage?.heightGradePreset ?? null
          })
        : null,
    [controlPackage, dataset, liveViewState?.scenarioId, project]
  )

  const scenarioQuickCards = useMemo(() => {
    if (resolvedScenario && resolvedScenario.quickCards.length > 0) {
      return resolvedScenario.quickCards
    }
    return scenarioCardsForTaskType(effectiveTaskType)
  }, [effectiveTaskType, resolvedScenario])

  const liveContextActions: Array<{ id: string; label: string; prompt: string }> = (() => {
    if (!project) return []
    if (controlPackage) {
      const isHsr = Boolean(resolvedScenario?.enableHsrCpiiiTables || controlPackage.hsrLayoutAudit)
      const step = liveViewState?.activeStep
      const exceededThirdSide = controlPackage.thirdSideCheck?.exceededPairCount ?? 0
      const topBlunder = controlPackage.thirdSideCheck?.suspectBlunders?.[0]
      const failedStations = controlPackage.stationChecks.filter((s) => !s.passed)

      const thirdSideAction =
        exceededThirdSide > 0
          ? {
              id: 'third-side',
              label: isZh ? `诊断第三边超限 (${exceededThirdSide}对)` : `Diagnose 3rd-side (${exceededThirdSide})`,
              prompt: isZh
                ? `当前工程「${project.name}」平差前${isHsr ? ' CPIII ' : '多站共视'}第三边余弦较差检核共发现 ${exceededThirdSide} 对超限（限差 ≤${controlPackage.thirdSideCheck?.limitMm.toFixed(1) ?? '2.0'} mm，最大极差 ${controlPackage.thirdSideCheck?.maxSpreadMm.toFixed(2)} mm${topBlunder ? `，首要疑似：${topBlunder.diagnosisZh}` : ''}）。请直接引用上下文检核明细，分析粗差根因并给出处置建议。`
                : `Project "${project.name}" found ${exceededThirdSide} exceeded pre-adjustment third-side cosine check pairs (limit <= ${controlPackage.thirdSideCheck?.limitMm.toFixed(1) ?? '2.0'} mm, max spread ${controlPackage.thirdSideCheck?.maxSpreadMm.toFixed(2)} mm). Diagnose root causes and recommend remediation using the synced context.`
            }
          : null
      const stationQcAction = {
        id: 'station-qc',
        label: isZh
          ? (failedStations.length > 0 ? `外业超限诊断 (${failedStations.length}站)` : '外业多测回核查')
          : (failedStations.length > 0 ? `Station QC Alerts (${failedStations.length})` : 'Multi-round Station QC'),
        prompt: isZh
          ? (failedStations.length > 0
              ? `请诊断当前工程「${project.name}」外业测站超限项（${failedStations
                  .map((s) => `${s.stationId} 指标差互差 ${s.maxIndexSpreadArcSec.toFixed(2)}″`)
                  .join('、')}），判断其对平面控制网与高程平差的具体影响及处置建议。`
              : `请核查当前「${project.name}」${controlPackage.stationFiles.length} 个原始手簿的外业多测回限差与闭合差质量。`)
          : (failedStations.length > 0
              ? `Diagnose station tolerance exceedances in "${project.name}" (${failedStations.map((s) => `${s.stationId} index spread ${s.maxIndexSpreadArcSec.toFixed(2)}"`).join(', ')}) and evaluate adjustment impact.`
              : `Verify multi-round station tolerance checks and closure quality across ${controlPackage.stationFiles.length} fieldbooks in "${project.name}".`)
      }
      const bindKnownAction = {
        id: 'bind-known',
        label: isZh ? '粘贴已知点配准' : 'Paste Known Points',
        prompt: isZh
          ? `我将直接粘贴「${project.name}」联测已知点/水准点坐标（推荐网端点：${controlPackage.candidateControlPointIds.join('、') || '待指定'}），请解析后直接调用控制网工具执行固定约束严密平差并同步五级归档：\n`
          : `I will paste known control / benchmark coordinates for "${project.name}" (suggested endpoints: ${controlPackage.candidateControlPointIds.join(', ') || 'TBD'}). Parse them, run constrained adjustment, and update the archive:\n`
      }
      const precisionAction = {
        id: 'precision-review',
        label: isZh
          ? (isHsr ? 'TSDI 相对精度与粗差复核' : '平差精度与粗差复核')
          : (isHsr ? 'TSDI Precision & Blunder Review' : 'Precision & Blunder Review'),
        prompt: isZh
          ? (isHsr
              ? `请直接结合当前「${project.name}」平面与高程严密平差的验后单位权中误差、相邻点相对点位中误差 M_ΔP（TB 10601 限差 ≤1.0 mm）、分类残差及 Baarda |w_i| 指标，出具总工级精度复核与粗差处置意见。`
              : `请直接结合当前「${project.name}」（${resolvedScenario?.standardCode ?? 'GB 50026'}）平面与高程严密平差的验后单位权中误差、导线/水准闭合差、最弱点中误差、最弱边相对精度及 Baarda 粗差指标，出具精度复核意见。`)
          : `Review posterior unit-weight sigma0, relative precision, weakest point/edge accuracy, and Baarda |w_i| outlier statistics for "${project.name}" (${resolvedScenario?.standardCode ?? 'GB 50026'}).`
      }
      const overlapZoneAction = {
        id: 'overlap-zone',
        label: isZh
          ? (isHsr ? '搭接与换带投影核查' : '投影改正与基准核查')
          : (isHsr ? 'Overlap & Projection Check' : 'Projection & Datum Check'),
        prompt: isZh
          ? (isHsr
              ? `请核查当前工程「${project.name}」的投影面长度变形（≤10~25 mm/km）、相邻标段 ≥6 对公共点搭接限差（|ΔX|,|ΔY|≤3mm, |ΔH|≤2mm）及换带双投影带设置建议。`
              : `请核查当前工程「${project.name}」的坐标系与投影面长度变形控制、两化改正参数及已知控制点起算兼容性。`)
          : `Verify projection distortion limits, reduction parameters, and datum compatibility for "${project.name}".`
      }
      const reportAction = {
        id: 'draft-report',
        label: isZh ? '撰写平差技术报告' : 'Draft Adjustment Report',
        prompt: isZh
          ? `请直接引用当前工程「${project.name}」上下文及已生成的确定性平差汇总，快速起草规范的《${resolvedScenario?.nameZh ?? '工程控制网'}严密平差技术报告》初稿（无需反复扫描全部 CSV 原始行）。`
          : `Using the synced context and deterministic adjustment summaries for "${project.name}", draft a standards-compliant technical adjustment report.`
      }
      const remeasureAction = {
        id: 'remeasure-update',
        label: isZh
          ? (isHsr ? '复测较差与同精度内插' : '复测较差与稳定性分析')
          : 'Re-measurement Stability Analysis',
        prompt: isZh
          ? `请基于当前工程「${project.name}」复测对比结果，评估超限测点分布并给出稳定性结论与处置方案。`
          : `Evaluate re-measurement epoch differences and point stability for "${project.name}" and recommend actions.`
      }

      if (step === 2) return [thirdSideAction, stationQcAction, precisionAction].filter((x): x is NonNullable<typeof x> => Boolean(x))
      if (step === 3) return [bindKnownAction, overlapZoneAction, stationQcAction]
      if (step === 4) return [precisionAction, thirdSideAction ?? stationQcAction, bindKnownAction]
      if (step === 5) return [reportAction, remeasureAction, precisionAction]
      return [thirdSideAction ?? stationQcAction, bindKnownAction, precisionAction, reportAction]
    }
    return scenarioQuickCards.slice(0, 3).map((card) => ({
      id: card.id,
      label: isZh ? card.titleZh : card.titleEn,
      prompt: isZh ? card.promptZh : card.promptEn
    }))
  })()

  const activePreviewFileName =
    liveViewState?.activePreviewFilePath
      ? liveViewState.activePreviewFilePath.split(/[\\/]/).pop() ?? liveViewState.activePreviewFilePath
      : null

  return <section className="engineering-conversation-surface flex h-full min-h-0 min-w-0 flex-col bg-ds-card" aria-label={t('engineeringSession')}>
    <header className="flex min-h-[44px] shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-ds-border-muted bg-ds-card px-3.5 py-1.5">
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-accent/10 text-accent">
        <Sparkles className="h-3.5 w-3.5" strokeWidth={1.9} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col justify-center gap-0.5">
        <h2 className="truncate whitespace-nowrap text-[13px] font-semibold leading-tight tracking-[-0.01em] text-ds-ink">{isZh ? 'Survey AI' : t('engineeringSession')}</h2>
        {project ? (
          <span
            data-testid="survey-ai-bound-project-badge"
            title={project.name}
            className="inline-flex w-fit max-w-full min-w-0 items-center gap-1 rounded-md bg-accent/10 px-1.5 py-0.5 text-[10.5px] font-semibold leading-none text-accent"
          >
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
            <span className="truncate">{project.name}</span>
          </span>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {project && typeof createEngineeringProjectThread === 'function' ? (
          <button
            type="button"
            data-testid="engineering-new-project-thread"
            disabled={!connected || busy || creatingNewThread}
            onClick={() => void handleStartFreshProjectThread()}
            title={isZh ? `为「${project.name}」开启新对话` : `New conversation for ${project.name}`}
            aria-label={isZh ? '新建项目对话' : 'New project conversation'}
            className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-ds-border-muted bg-ds-subtle px-2 text-[11.5px] font-medium text-ds-ink transition hover:border-accent/40 hover:bg-accent/5 hover:text-accent disabled:opacity-50"
          >
            {creatingNewThread ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <MessageSquarePlus className="h-3.5 w-3.5" />}
            <span>{isZh ? '新对话' : 'New'}</span>
          </button>
        ) : null}
        <button type="button" className={iconButton} title={t('engineeringUnifiedImport')} aria-label={t('engineeringUnifiedImport')} disabled={!connected} onClick={onImportData}><Upload className="h-3.5 w-3.5" /></button>
        <button type="button" className={iconButton} title={t(computationLabel)} aria-label={t(computationLabel)} onClick={() => onOpenTab(computationTab)}><Compass className="h-3.5 w-3.5" /></button>
        <button type="button" className={iconButton} title={t('engineeringRefreshContext')} aria-label={t('engineeringRefreshContext')} onClick={onRefresh}><RefreshCw className="h-3.5 w-3.5" /></button>
        {onCollapse ? <button type="button" className={iconButton} title={isZh ? '收起内业 AI 面板' : 'Collapse AI panel'} aria-label={isZh ? '收起内业 AI 面板' : 'Collapse AI panel'} onClick={onCollapse}><PanelRightClose className="h-3.5 w-3.5" /></button> : null}
      </div>
    </header>
    {project && projectThreads.length > 1 ? (
      <div
        data-testid="engineering-project-thread-switcher"
        className="flex shrink-0 items-center gap-2 border-b border-ds-border-muted bg-ds-subtle px-3.5 py-1.5 text-[11.5px]"
      >
        <span className="shrink-0 text-ds-faint">{isZh ? `项目会话 (${projectThreads.length})` : `Chats (${projectThreads.length})`}</span>
        <select
          aria-label={isZh ? '切换当前项目历史对话' : 'Switch project conversation'}
          value={engineeringThreadActive && activeThreadId ? activeThreadId : ''}
          disabled={!connected || busy}
          onChange={(event) => void handleSwitchProjectThread(event.target.value)}
          className="h-7 min-w-0 flex-1 truncate rounded-md border border-ds-border-muted bg-ds-card px-2 text-[11.5px] text-ds-ink outline-none focus:border-accent"
        >
          {projectThreads.map((thread, idx) => {
            const count = thread.messageCount ?? 0
            const dateTag = Number.isFinite(Date.parse(thread.updatedAt))
              ? new Date(thread.updatedAt).toLocaleDateString(isZh ? 'zh-CN' : 'en-US', { month: 'numeric', day: 'numeric' })
              : ''
            const rawTitle = (thread.title ?? '').trim()
            const escapedProj = project.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
            const customTitle = rawTitle
              .replace(new RegExp(`^Survey\\s+AI\\s*·\\s*${escapedProj}\\s*(?:[·—–-]\\s*)?`, 'i'), '')
              .replace(/^Survey\s+AI\s*·\s*/i, '')
              .trim()
            const baseLabel =
              customTitle && customTitle !== project.name
                ? customTitle
                : count === 0
                  ? (isZh ? `新对话 #${idx + 1}` : `New chat #${idx + 1}`)
                  : (isZh ? `会话 #${idx + 1}` : `Chat #${idx + 1}`)
            const meta = [count > 0 ? (isZh ? `${count}条` : `${count}`) : null, dateTag || null]
              .filter(Boolean)
              .join(' · ')
            return (
              <option key={thread.id} value={thread.id}>
                {meta ? `${baseLabel} · ${meta}` : baseLabel}
              </option>
            )
          })}
        </select>
      </div>
    ) : null}
    {project && (controlPackage || liveViewState) ? (
      <div
        className="shrink-0 border-b border-indigo-200/70 bg-indigo-50/55 px-3.5 py-2 text-[11px] dark:border-indigo-500/20 dark:bg-indigo-500/10"
        data-testid={controlPackage ? 'survey-ai-control-package-bridge' : 'survey-ai-live-context-card'}
      >
        <div className="flex items-center justify-between gap-2 text-indigo-950 dark:text-indigo-100">
          <span className="flex min-w-0 items-center gap-1.5 truncate font-semibold">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
            <span className="truncate">
              {isZh ? `已同步左侧项目「${project.name}」` : `Synced project "${project.name}"`}
              {liveViewState?.activeStepLabel
                ? ` · ${liveViewState.activeStepLabel}`
                : liveViewState?.stageLabel
                  ? ` · ${liveViewState.stageLabel}`
                  : ''}
            </span>
          </span>
          <span className="shrink-0 text-[11px] text-indigo-700/85 dark:text-indigo-300/85">
            {controlPackage
              ? isZh
                ? `${controlPackage.stationFiles.length}手簿${controlPackage.planeSolution ? ` · σ₀=±${controlPackage.planeSolution.sigma0.toFixed(3)}` : ''}`
                : `${controlPackage.stationFiles.length} files${controlPackage.planeSolution ? ` · σ₀=±${controlPackage.planeSolution.sigma0.toFixed(3)}` : ''}`
              : dataset
                ? isZh
                  ? `${dataset.observationCount}条观测`
                  : `${dataset.observationCount} obs`
                : isZh
                  ? '实时上下文'
                  : 'Live context'}
          </span>
        </div>
        {activePreviewFileName ? (
          <div className="mt-1 flex items-center gap-1.5 text-[11px] text-indigo-800/90 dark:text-indigo-200/90">
            <FileText className="h-3 w-3 shrink-0" />
            <span className="truncate">
              {isZh ? `当前预览文件已纳入上下文：${activePreviewFileName}` : `Preview file in context: ${activePreviewFileName}`}
            </span>
          </div>
        ) : null}
        {liveContextActions.length > 0 ? (
          <div className="mt-1.5 flex flex-wrap gap-1">
            {liveContextActions.map((act) => (
              <button
                key={act.id}
                type="button"
                onClick={() => setGoal(act.prompt)}
                className="rounded-md border border-indigo-200 bg-ds-card px-2 py-0.5 text-[11.5px] font-medium text-indigo-700 transition hover:bg-indigo-100 dark:border-indigo-400/30 dark:text-indigo-200 dark:hover:bg-indigo-500/20"
              >
                {act.label}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    ) : null}
    {!connected || notice || error ? <div role="status" className="shrink-0 border-b border-amber-200/70 bg-amber-50/70 px-3.5 py-2 text-[12px] text-amber-800 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-200">
      <p className="flex items-start gap-2 break-words"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{notice || (error ? surveyRuntimeErrorText(error, i18n.language) : connectionMessage)}</p>
      <div className="mt-1 flex flex-wrap gap-3 font-medium"><button type="button" onClick={retryRuntime} className="hover:underline">{t('engineeringRuntimeRetry')}</button><button type="button" onClick={() => openSettings('agents')} className="hover:underline">{t('engineeringCheckConfig')}</button></div>
    </div> : null}
    {connected && projectId && timelineThreadId && sessionReadStatus !== 'ready' ? <div
      role={sessionReadStatus === 'error' ? 'alert' : 'status'}
      aria-live={sessionReadStatus === 'error' ? 'assertive' : 'polite'}
      data-testid="engineering-session-read-state"
      data-state={sessionReadStatus}
      className={`shrink-0 border-b px-3.5 py-2 text-[12px] ${sessionReadStatus === 'error' ? 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200' : 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200'}`}
    >
      <p className="flex items-start gap-2 break-words">{sessionReadLoading && !sessionReadErrors.length ? <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />}{sessionReadMessage}</p>
      {sessionReadErrors.length ? <button type="button" data-testid="engineering-session-retry" onClick={retrySessionRead} className="mt-1 font-medium underline underline-offset-2">{t('engineeringSessionRetry')}</button> : null}
    </div> : null}
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {timelineHasActivity ? (
        <MessageTimeline
          viewMode="concise"
          blocks={timelineBlocks}
          activeControls={conversationControls}
          replyQuestionId={replyQuestion?.id}
          pausedTaskQuestionRequestIds={pausedTaskQuestionRequestIds}
          taskActivity={
            timelineThreadId ? (
              <>
                {hasTaskStatusBridge ? (
                  <TaskRunStatusBar
                    threadId={timelineThreadId}
                    runtimeReady={connected}
                    conversationActive={conversationActive}
                    conversationControls={conversationControls}
                    visibleMessageIds={timelineMessageIds}
                    onOpenArtifact={(task, artifact) => {
                      if (task.workspaceRoot && artifact.relativePath) {
                        previewWorkspaceFile({
                          workspaceRoot: task.workspaceRoot,
                          path: artifact.relativePath
                        })
                      }
                    }}
                  />
                ) : null}
                <ConversationChecklist
                  key={timelineThreadId}
                  threadId={timelineThreadId}
                  conversationActive={conversationActive}
                  onOpenPlan={handleOpenPlanInEngineering}
                />
              </>
            ) : undefined
          }
          liveReasoning={timelineLiveReasoning}
          live={timelineLiveAssistant}
          activeThreadId={timelineThreadId}
          runtimeConnection={runtimeConnection}
          runtimeError={error ? surveyRuntimeErrorText(error, i18n.language) : error}
          onRetryConnection={retryRuntime}
          onOpenSettings={() => openSettings('agents')}
          onSelectSuggestion={setGoal}
          planActionsBusy={busy}
          onBuildPlan={handleBuildPlanInEngineering}
          onOpenPlan={handleOpenPlanInEngineering}
          onRequestCitationFix={handleRequestCitationFixInEngineering}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col justify-center overflow-y-auto px-4 py-5" data-testid="engineering-ai-empty-state">
          <div className="mx-auto w-full max-w-md">
            <div className="flex items-center gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-ds-border-muted bg-ds-subtle text-accent shadow-2xs">
                <Sparkles className="h-4 w-4" strokeWidth={1.85} />
              </span>
              <div className="min-w-0">
                <h2 className="truncate text-[14.5px] font-semibold tracking-[-0.01em] text-ds-ink">{project ? t('engineeringAiTitle') : t('engineeringNoProject')}</h2>
                <p className="mt-0.5 truncate text-[12px] text-ds-muted">
                  {project
                    ? (isZh
                        ? `已绑定「${project.name}」${resolvedScenario ? ` · ${resolvedScenario.shortBadgeZh}` : ''}，支持任意测量问答与工具执行`
                        : `Bound to "${project.name}" — full unified AI harness`)
                    : t('engineeringSimpleOverview')}
                </p>
              </div>
            </div>
            {!project ? (
              <button type="button" onClick={onCreateProject} disabled={!connected} className="mt-4 inline-flex h-9 items-center gap-2 rounded-lg bg-accent px-3.5 text-[12px] font-semibold text-white transition hover:brightness-105 disabled:opacity-50"><Plus className="h-4 w-4" />{t('engineeringActionCreateProject')}</button>
            ) : (
              <div className="mt-4 grid w-full grid-cols-1 gap-1.5 text-left" data-testid="engineering-ai-scenario-cards">
                {scenarioQuickCards.map((card) => (
                  <button
                    key={card.id}
                    type="button"
                    onClick={() => setGoal(isZh ? card.promptZh : card.promptEn)}
                    className="group flex items-start justify-between gap-2.5 rounded-xl border border-ds-border-muted bg-ds-subtle px-3 py-2.5 text-left transition hover:border-ds-border hover:bg-ds-hover"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block text-[12px] font-semibold text-ds-ink transition group-hover:text-accent">
                        {isZh ? card.titleZh : card.titleEn}
                      </span>
                      <span className="mt-0.5 line-clamp-1 block text-[11px] leading-4 text-ds-muted">
                        {isZh ? card.descZh : card.descEn}
                      </span>
                    </span>
                    <ArrowUpRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ds-faint opacity-0 transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-accent group-hover:opacity-100" />
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
    {engineeringThreadActive && sessionDeliverables.length > 0 ? (
      <div
        data-testid="engineering-deliverables-bar"
        className="mx-3 mb-1.5 flex shrink-0 flex-wrap items-center gap-1.5 rounded-xl border border-ds-border-muted bg-ds-subtle px-3 py-1.5 text-[11.5px]"
      >
        {sessionDeliverables.slice(0, 4).map((target) => {
          const label = isSlideDeckTargetPath(target.path)
            ? slideDeckDisplayName(target.path, isZh)
            : target.path.split(/[\\/]/).pop() || target.path
          return (
            <button
              key={`${target.workspaceRoot ?? workspaceRoot}:${target.path}`}
              type="button"
              onClick={() => previewWorkspaceFile({ workspaceRoot: target.workspaceRoot ?? workspaceRoot, path: target.path })}
              className="inline-flex h-7 max-w-full items-center gap-1 rounded-md border border-accent/35 bg-accent/5 px-2 text-[11px] font-medium text-accent hover:bg-accent/10"
            >
              <FileText className="h-3 w-3 shrink-0" />
              <span className="truncate">{label}</span>
              <Eye className="h-3 w-3 shrink-0 opacity-80" />
            </button>
          )
        })}
      </div>
    ) : null}
    <EngineeringProjectSuggestions key={`${projectId}:${timelineThreadId}`} projectId={projectId} threadId={timelineThreadId} connected={connected} busy={busy} refreshKey={lastSeq} onRefresh={onRefresh} />
    {(planThreadId === timelineThreadId && planHistory.length > 1) || selectedPlanId ? <details className="shrink-0 border-t border-ds-border-muted px-3 py-2 text-[11px]"><summary className="cursor-pointer text-ds-muted">{t('engineeringPlanHistory')}</summary><label className="mt-2 flex items-center gap-2 text-[11px] text-ds-muted"><span className="sr-only">{t('engineeringPlanHistory')}</span><select aria-label={t('engineeringPlanHistory')} value={selectedPlanId} disabled={!connected || busy || planBusy} onChange={event => {
      setPlanSelection({ scope: actionScope, id: event.target.value }); setAiPlan(null); setTaskRun(null); setApprovedSteps([]); setNotice(null)
    }} className="h-8 min-w-0 flex-1 rounded-lg border border-ds-border bg-ds-card px-2 text-[12px] text-ds-ink"><option value="">{t('engineeringPlanLatest')}</option>{planHistory.map((plan, index) => <option key={plan.id} value={plan.id}>{t('engineeringPlanHistoryItem', { number: index + 1 })} · {engineeringProfessionalStepText(plan.goal, i18n.language).slice(0, 100)}</option>)}</select></label></details> : null}
    {scopedPlan ? <section className="max-h-[35%] shrink-0 overflow-y-auto border-t border-ds-border-muted" aria-label={t('engineeringTypedPlan')}>
      <button type="button" aria-expanded={showPlan} onClick={() => setExpandedPlanId(showPlan ? null : scopedPlanKey)} className="flex min-h-10 w-full items-center gap-2 px-3 text-left text-[12px]"><ClipboardList className="h-4 w-4 shrink-0 text-accent" /><span className="min-w-0 flex-1 truncate">{t('engineeringTypedPlan')}</span><span className="text-ds-muted">{phaseLabel(planStatus ?? scopedPlan.status, t)}</span><ChevronDown className={`h-4 w-4 ${showPlan ? 'rotate-180' : ''}`} /></button>
      {scopedPlan.steps.filter(step => step.tool === 'survey_network_reimport').map(step => <div key={step.id} data-testid="engineering-plan-source-preparation" className="border-t border-ds-border-muted px-3 py-2.5 text-[11px]">
        <p className="font-medium">{t('engineeringPlanSourcePreparation')}</p>
        <p className="mt-1 break-words">{t('engineeringPlanSourceDeclaration', {
          network: surveyNetworkTypeLabel(typeof step.parameters?.networkType === 'string' ? step.parameters.networkType : undefined, t),
          point: step.parameters?.knownPointId, height: step.parameters?.knownPointHeight, datum: step.parameters?.verticalDatum
        })}</p>
        <p className="mt-1 text-ds-muted">{t('engineeringPlanSourcePreservation')}</p>
      </div>)}
      {!showPlan ? <div className="border-t border-ds-border-muted px-3 py-2.5 text-[11px]">
        <p className="break-words font-medium text-ds-ink">{displayPlanGoal}</p>
        <p role="status" aria-live="polite" className="mt-1 text-ds-muted">{completedStepCount}/{scopedPlan.steps.length} · {phaseLabel(planStatus ?? scopedPlan.status, t)}</p>
        {!executionAttempted ? <dl className="mt-2 space-y-1 text-ds-muted"><div><dt className="inline">{t('engineeringPlanInput')}: </dt><dd className="inline">{dataset?.sourceFileName ?? t('engineeringPlanCurrentInputs')}</dd></div><div><dt className="inline">{t('engineeringPlanOutputs')}: </dt><dd className="inline">{[...new Set(scopedPlan.steps.flatMap(step => step.expectedOutputs ?? []))].map(output => t(`engineeringPlanOutput.${output}`, { defaultValue: t('engineeringPlanSavedResult') })).join(' · ')}</dd></div></dl> : <p className="mt-1 text-ds-muted">{displayPendingPlanStepTitle}</p>}
        {needsApproval && compact ? <p className="mt-2 text-ds-muted">{t('engineeringPlanConfirmationHint')}</p> : null}
        {navigationButton(compactPlanTarget)}
      </div> : null}
      {showPlan ? <div className="space-y-2 px-3 pb-3">
        <p className="break-words text-[12px] font-medium">{displayPlanGoal}</p>
        {scopedPlan.steps.map((step, index) => <div key={step.id} className="border-b border-ds-border-muted pb-2 text-[12px]" data-testid="engineering-plan-step-review" data-step-id={step.id} data-step-state={planSteps[index]?.state}>
          <label className="flex items-start gap-2">
            {needsApproval && !compact && step.risk !== 'read' ? <input type="checkbox" checked={approvedSteps.includes(step.id)} onChange={(event) => setApprovedSteps((current) => event.target.checked ? [...current, step.id] : current.filter((id) => id !== step.id))} className="mt-0.5" /> : null}
            <span className="min-w-0 break-words">{engineeringProfessionalStepText(surveyLegacyDiagnosticText(step.title, i18n.language), i18n.language)}<span className="ml-2 text-[11px] text-ds-muted">{step.risk === 'read' ? t('engineeringRiskRead') : t('engineeringRiskApproval')}</span></span>
          </label>
          <p className={`mt-1 flex items-center gap-1 text-[11px] ${planSteps[index]?.state === 'done' ? 'text-green-700 dark:text-green-300' : planSteps[index]?.state === 'blocked' ? 'text-amber-700 dark:text-amber-300' : 'text-ds-muted'}`}>
            {planSteps[index]?.state === 'done' ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> : planSteps[index]?.state === 'blocked' ? <AlertTriangle className="h-3.5 w-3.5 shrink-0" /> : <Circle className="h-3.5 w-3.5 shrink-0" />}
            {t(planSteps[index]?.state === 'done' ? 'engineeringPlanStepReceiptConfirmed' : !executionAttempted ? 'engineeringPlanNotExecuted' : planSteps[index]?.state === 'blocked' ? 'engineeringPlanStepReceiptMissing' : 'engineeringPlanStepReceiptPending')}
          </p>
          {step.expectedOutputs?.length ? <p className="mt-2 text-[11px] text-ds-muted">{t('engineeringPlanOutputs')}: {step.expectedOutputs.map(output => t(`engineeringPlanOutput.${output}`, { defaultValue: engineeringProfessionalStepText(output, i18n.language) })).join(' · ')}</p> : null}
          {navigationButton(navigationContext && scopedPlan.status !== 'stale' ? planStepNavigationTarget(navigationContext, scopedPlan.projectId, step) : null)}
        </div>)}
        {!parameterIssues.length && !planReviewComplete ? <p role="status" className="text-[11px] text-amber-700 dark:text-amber-300">{t('engineeringPlanDetailsMissing')}</p> : null}
        {needsExecutionAttention && !parameterIssues.length && !hasCompleteExecutionEvidence(scopedPlan) ? <p role="status" data-testid="engineering-plan-incomplete-evidence" className="text-[11px] text-amber-700 dark:text-amber-300">{t('engineeringPlanExecutionIncomplete', { completed: completedStepCount, total: scopedPlan.steps.length })}</p> : null}
        {taskDiagnostic ? <p data-testid="engineering-task-diagnostic" className="break-words text-[11px] text-amber-700 dark:text-amber-300">{engineeringProfessionalAnswerText(formatRuntimeError(new Error(taskDiagnostic), t('engineeringStatusNeedsAttention')), i18n.language)}</p> : null}
      </div> : null}
      {parameterIssues.length ? <div role="status" data-testid="engineering-plan-parameter-issues" className="border-t border-ds-border-muted px-3 py-2.5 text-[11px] text-amber-700 dark:text-amber-300"><p>{t('engineeringPlanParametersBlocked')}</p><button type="button" data-testid="engineering-repair-plan" disabled={busy || !engineeringThreadActive} onClick={() => prepareEngineeringQuestion(workspaceRoot, projectId, t('engineeringPlanRepairQuestion', { id: '', goal: engineeringProfessionalText(scopedPlan.goal), issues: t('engineeringPlanParametersBlocked') }), { projectId, projectRevision: project?.revision, section: 'plan' })} className="mt-2 min-h-8 text-accent disabled:opacity-50">{t('engineeringPlanRepair')}</button></div> : null}
      {compact && needsApproval ? <div className="px-3 pb-2">{scopedPlan.steps.filter(requiresSeparateConfirmation).map(step => <label key={step.id} className="flex min-h-11 items-center gap-2 text-[12px] text-amber-800 dark:text-amber-200"><input type="checkbox" checked={approvedSteps.includes(step.id)} onChange={event => setApprovedSteps(current => event.target.checked ? [...current, step.id] : current.filter(id => id !== step.id))} />{t('engineeringPlanConfirmRisk', { action: engineeringProfessionalStepText(step.title, i18n.language) })}</label>)}</div> : null}
      <div className="flex flex-wrap gap-2 px-3 pb-3">
        {planReviewComplete && (needsApproval || scopedPlan.status === 'approved') ? <button type="button" onClick={() => void approveAndStartPlan(false)} disabled={planBusy || busy || !connected || !engineeringThreadActive || (needsApproval && !riskConfirmed)} className="inline-flex h-8 shrink-0 items-center gap-2 whitespace-nowrap rounded-md bg-accent px-3 text-[12px] font-medium text-white disabled:opacity-50">{planBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}{t('engineeringApproveAndStart')}</button> : null}
        {planReviewComplete && needsApproval && !riskConfirmed ? (
          <button
            type="button"
            data-testid="engineering-approve-all-and-start"
            onClick={() => {
              if (scopedPlan.steps.some((step) => step.risk !== 'read')) {
                setBatchConfirmOpen(true)
              } else {
                void approveAndStartPlan(true)
              }
            }}
            disabled={planBusy || busy || !connected || !engineeringThreadActive}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-accent/40 bg-accent/10 px-3 text-[12px] font-semibold text-accent hover:bg-accent/15 disabled:opacity-50"
          >
            {planBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
            {isZh ? '一键确认全部并执行' : 'Confirm all & start'}
          </button>
        ) : null}
        {canResumePlan ? <button type="button" data-testid="engineering-resume" onClick={() => void resumeExecutionPlan()} disabled={planBusy} className="inline-flex h-8 shrink-0 items-center gap-2 whitespace-nowrap rounded-md bg-accent px-3 text-[12px] font-medium text-white disabled:opacity-50">{planBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}{t('engineeringResumePlan')}</button> : null}
        {canReplan ? <button type="button" data-testid="engineering-replan" onClick={() => void replanStalePlan()} disabled={planBusy || busy || !connected || !engineeringThreadActive} className="inline-flex h-8 shrink-0 items-center gap-2 whitespace-nowrap rounded-md bg-accent px-3 text-[12px] font-medium text-white disabled:opacity-50">{planBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}{planBusy ? t('engineeringReplanning') : t('engineeringReplan')}</button> : null}
      </div>
    </section> : null}
    {selectedEvidence ? <div className="shrink-0 border-t border-ds-border-muted px-3 py-1 text-[11px]"><span>{t('engineeringEvidenceLocated')}</span>{navigationButton(selectedTarget)}</div> : null}
    {evidenceCards.length ? <details className="max-h-[20%] shrink-0 overflow-y-auto border-t border-ds-border-muted px-3 py-2 text-[11px]"><summary className="cursor-pointer text-ds-muted"><FileCheck2 className="mr-1 inline h-3.5 w-3.5" />{t('engineeringEvidenceReturn')} ({evidenceCards.length})</summary>{evidenceCards.map((card) => <div key={card.id} className="mt-2 break-words"><p className="font-medium">{engineeringProfessionalAnswerText(surveyLegacyDiagnosticText(card.title, i18n.language), i18n.language)}</p><p className="text-ds-muted">{engineeringProfessionalAnswerText(surveyLegacyDiagnosticText(card.summary, i18n.language), i18n.language)}</p>{navigationButton(navigationContext ? evidenceCardNavigationTarget(navigationContext, card) : null)}</div>)}</details> : null}
    {project && timelineHasActivity && !busy ? (
      <div
        data-testid="engineering-ai-scenario-quickbar"
        className="flex shrink-0 items-center gap-1.5 overflow-x-auto px-3 pr-8 pt-1 pb-0.5 [mask-image:linear-gradient(to_right,black_calc(100%-28px),transparent)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {scenarioQuickCards.slice(0, 4).map((card) => (
          <button
            key={card.id}
            type="button"
            title={isZh ? `${card.titleZh}：${card.descZh}` : `${card.titleEn}: ${card.descEn}`}
            onClick={() => setGoal(isZh ? card.promptZh : card.promptEn)}
            className="inline-flex h-7 max-w-[180px] shrink-0 items-center gap-1.5 rounded-md border border-ds-border-muted bg-ds-subtle px-2.5 text-[11.5px] font-medium text-ds-muted transition hover:border-accent/40 hover:bg-accent/5 hover:text-accent"
          >
            <Sparkles className="h-3 w-3 shrink-0 text-accent" />
            <span className="truncate">{isZh ? card.titleZh : card.titleEn}</span>
          </button>
        ))}
      </div>
    ) : null}
    <div className="flex shrink-0 justify-center px-3 pb-3 pt-1.5"><EngineeringComposer workspaceRoot={workspaceRoot} projectId={projectId} ready={connected} threadId={timelineThreadId} unavailableReason={connectionMessage} replyQuestion={replyQuestion} onSurveyFiles={onSurveyFiles} /></div>
    {scopedPlan && batchConfirmOpen ? (
      <EngineeringPlanConfirmDialog
        open={batchConfirmOpen}
        goal={displayPlanGoal}
        steps={scopedPlan.steps.map((step) => ({
          ...step,
          title: engineeringProfessionalStepText(surveyLegacyDiagnosticText(step.title, i18n.language), i18n.language),
          expectedOutputs: step.expectedOutputs?.map((output) =>
            t(`engineeringPlanOutput.${output}`, { defaultValue: engineeringProfessionalStepText(output, i18n.language) })
          )
        }))}
        locale={i18n.language}
        busy={planBusy}
        onCancel={() => setBatchConfirmOpen(false)}
        onConfirm={() => {
          setBatchConfirmOpen(false)
          void approveAndStartPlan(true)
        }}
      />
    ) : null}
  </section>
}
