import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import type { ApprovalPolicy, SandboxMode } from '@shared/app-settings'
import type { CallableCapabilityChoice, CallableCapabilityReference } from '@shared/callable-capabilities'
import type { ChatBlock } from '../../agent/types'
import { getProvider } from '../../agent/registry'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import type { CoreRuntimeInfoJson } from '../../agent/runtime-contract'
import { prepareImageAttachmentUpload } from '../../lib/image-attachment-upload'
import { attachmentImportErrorKey, selectFilesForAvailableAttachmentSlots } from '../../lib/attachment-selection'
import { useChatStore } from '../../store/chat-store'
import { FloatingComposer, type ComposerExecutionSettings } from '../chat/FloatingComposer'
import { composerReasoningEffortRequestValue, type ComposerReasoningEffort } from '../chat/FloatingComposerModelPicker'
import { parseGuiPlanCommand } from '../../plan/plan-command'
import { EMPTY_ENGINEERING_DRAFT, useEngineeringConversationDrafts } from './engineering-conversation-drafts'
import { isSurveyImportFile, SURVEY_FILE_ACCEPT } from './survey-file-selection'
import { engineeringProfessionalText } from './engineering-professional-text'

type RuntimeSkillItem = {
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
}

const PRIORITY_ENGINEERING_SKILL_IDS = new Set([
  'di-bao-monitoring',
  'operational-monitoring',
  'rail-any-station-control-network',
  'engineering-delivery',
  'third-party-monitoring',
  'tender-master',
  'ppt-master',
  'antv-chart-skill',
  'arch-diagram-skill'
])

function professionalAttachmentError(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : String(error)
  const cleaned = engineeringProfessionalText(raw)
  return cleaned || fallback
}

export function EngineeringComposer({ workspaceRoot, projectId, ready, threadId, unavailableReason, replyQuestion, onSurveyFiles }: {
  workspaceRoot: string
  projectId: string
  ready: boolean
  threadId: string | null
  unavailableReason?: string
  replyQuestion?: Extract<ChatBlock, { kind: 'user_input' }>
  onSurveyFiles: (files: File[]) => void
}): ReactElement {
  const { t } = useTranslation('common')
  const scope = JSON.stringify([workspaceRoot, projectId])
  const draft = useEngineeringConversationDrafts((state) => state.drafts[scope] ?? EMPTY_ENGINEERING_DRAFT)
  const update = useEngineeringConversationDrafts((state) => state.update)
  const { busy, queuedMessages, composerModel, composerProviderId, composerPickList, composerModelGroups, setComposerModel, sendMessage, interrupt, removeQueuedMessage, probeRuntime, resolveUserInput } = useChatStore(useShallow((state) => ({
    busy: state.busy, queuedMessages: state.queuedMessages,
    composerModel: state.composerModel, composerPickList: state.composerPickList, composerModelGroups: state.composerModelGroups,
    composerProviderId: state.composerProviderId,
    setComposerModel: state.setComposerModel, sendMessage: state.sendMessage, interrupt: state.interrupt, removeQueuedMessage: state.removeQueuedMessage,
    probeRuntime: state.probeRuntime, resolveUserInput: state.resolveUserInput
  })))
  const mode: 'agent' | 'plan' = draft.mode === 'plan' ? 'plan' : 'agent'
  const setMode = (nextMode: 'agent' | 'plan'): void => update(scope, (value) => ({ ...value, mode: nextMode }))
  const submittingQuestionRef = useRef<string | null>(null)
  const [runtimeInfo, setRuntimeInfo] = useState<CoreRuntimeInfoJson | null>(null)
  const [executionSettings, setExecutionSettings] = useState<ComposerExecutionSettings | null>(null)
  const [executionApplying, setExecutionApplying] = useState(false)
  const [rawSkills, setRawSkills] = useState<RuntimeSkillItem[] | undefined>(undefined)
  const [selectedCapabilitiesByScope, setSelectedCapabilitiesByScope] = useState<Record<string, CallableCapabilityChoice[]>>({})
  const selectedCapabilities = selectedCapabilitiesByScope[scope] ?? []
  const selectCapability = (choice: CallableCapabilityChoice): void => {
    setSelectedCapabilitiesByScope((prev) => {
      const current = prev[scope] ?? []
      if (current.some((item) => item.kind === choice.kind && item.id === choice.id)) return prev
      return { ...prev, [scope]: [...current, choice] }
    })
  }
  const removeCapability = (reference: CallableCapabilityReference): void => {
    setSelectedCapabilitiesByScope((prev) => {
      const current = prev[scope] ?? []
      return { ...prev, [scope]: current.filter((item) => !(item.kind === reference.kind && item.id === reference.id)) }
    })
  }

  // Balanced default reasoning effort ('medium') prevents multi-minute stalling
  // on routine surveying Q&A and report drafting while keeping each project's
  // effort selection independent and 'high' / 'max' one click away.
  const effort = draft.reasoningEffort ?? 'medium'
  const setEffort = (reasoningEffort: ComposerReasoningEffort): void => update(scope, value => ({ ...value, reasoningEffort }))
  const isCurrentThread = (): boolean => {
    const state = useChatStore.getState()
    const thread = state.threads.find((item) => item.id === threadId)
    return state.route === 'engineering' && state.activeThreadId === threadId && thread?.domain === 'engineering' && thread.projectId === projectId && thread.workspace === workspaceRoot
  }

  useEffect(() => {
    let cancelled = false
    if (!ready) { setRuntimeInfo(null); return }
    void getProvider().getRuntimeInfo?.().then((info) => { if (!cancelled) setRuntimeInfo(info) }).catch(() => { if (!cancelled) setRuntimeInfo(null) })
    return () => { cancelled = true }
  }, [ready])

  useEffect(() => {
    let cancelled = false
    if (typeof window === 'undefined' || typeof window.workwise?.getSettings !== 'function') return
    void rendererRuntimeClient.getSettings()
      .then((settings) => {
        if (cancelled || !settings?.agents?.kun) return
        setExecutionSettings({
          approvalPolicy: settings.agents.kun.approvalPolicy,
          sandboxMode: settings.agents.kun.sandboxMode
        })
      })
      .catch(() => undefined)
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    let cancelled = false
    if (!ready || typeof window === 'undefined' || typeof window.workwise?.runtimeRequest !== 'function') {
      setRawSkills(undefined)
      return
    }
    const query = workspaceRoot ? `?workspace=${encodeURIComponent(workspaceRoot)}` : ''
    void rendererRuntimeClient.runtimeRequest(`/v1/skills${query}`)
      .then((response) => {
        if (cancelled || !response.ok) return
        const parsed = JSON.parse(response.body) as { skills?: RuntimeSkillItem[] }
        if (Array.isArray(parsed.skills)) setRawSkills(parsed.skills)
      })
      .catch(() => undefined)
    return () => { cancelled = true }
  }, [ready, workspaceRoot])

  const skillCommands = useMemo(() => {
    if (!rawSkills) return undefined
    return [...rawSkills].sort((left, right) => {
      const leftPriority = PRIORITY_ENGINEERING_SKILL_IDS.has(left.id) ? 0 : 1
      const rightPriority = PRIORITY_ENGINEERING_SKILL_IDS.has(right.id) ? 0 : 1
      if (leftPriority !== rightPriority) return leftPriority - rightPriority
      return left.name.localeCompare(right.name)
    })
  }, [rawSkills])

  const handleExecutionSettingsChange = (patch: Partial<ComposerExecutionSettings>): void => {
    if (!executionSettings || executionApplying || typeof window.workwise?.setSettings !== 'function') return
    const previous = executionSettings
    const next = { ...previous, ...patch }
    setExecutionSettings(next)
    setExecutionApplying(true)
    void rendererRuntimeClient.setSettings({
      agents: {
        kun: {
          ...(patch.approvalPolicy ? { approvalPolicy: patch.approvalPolicy as ApprovalPolicy } : {}),
          ...(patch.sandboxMode ? { sandboxMode: patch.sandboxMode as SandboxMode } : {})
        }
      }
    }).then((saved) => {
      if (saved?.agents?.kun) {
        setExecutionSettings({
          approvalPolicy: saved.agents.kun.approvalPolicy,
          sandboxMode: saved.agents.kun.sandboxMode
        })
      }
      void probeRuntime?.('background')
    }).catch(() => {
      setExecutionSettings(previous)
    }).finally(() => setExecutionApplying(false))
  }

  const pickAttachments = async (files: File[]): Promise<void> => {
    const provider = getProvider()
    const capabilities = runtimeInfo?.capabilities.attachments
    const current = useEngineeringConversationDrafts.getState().drafts[scope] ?? EMPTY_ENGINEERING_DRAFT
    if (!ready || !threadId || !isCurrentThread() || !capabilities?.available || current.uploading) return
    const surveyFiles = files.filter(isSurveyImportFile)
    if (surveyFiles.length) onSurveyFiles(surveyFiles)
    files = files.filter((file) => !isSurveyImportFile(file))
    if (!files.length) return
    update(scope, (value) => ({ ...value, uploading: true, error: null }))
    try {
      const selected = selectFilesForAvailableAttachmentSlots(files, current.attachments.length)
      if (selected.reduce((sum, file) => sum + file.size, 0) > 500 * 1024 * 1024) throw new Error(t('engineeringAttachmentBatchLimit'))
      for (const file of selected) {
        if (file.size > 200 * 1024 * 1024) throw new Error(t('engineeringAttachmentSizeLimit', { name: file.name }))
        const id = `import_${crypto.randomUUID()}`
        update(scope, (value) => ({ ...value, attachments: [...value.attachments, { id, name: file.name, mimeType: file.type, byteSize: file.size, state: 'parsing' }] }))
        try {
          if (file.type.startsWith('image/')) {
            if (!provider.uploadAttachment) throw new Error(t('composerAttachmentUnavailable'))
            const prepared = await prepareImageAttachmentUpload(file, capabilities)
            const attachment = await provider.uploadAttachment({ name: file.name, ...prepared, threadId, workspace: workspaceRoot })
            update(scope, (value) => ({ ...value, attachments: value.attachments.map((item) => item.id === id ? { ...attachment, state: 'ready', previewUrl: `data:${prepared.mimeType};base64,${prepared.dataBase64}` } : item) }))
          } else {
            const sourcePath = window.workwise.getPathForFile(file)
            if (!sourcePath) throw new Error('attachment original path unavailable')
            update(scope, (value) => ({ ...value, attachments: value.attachments.map((item) => item.id === id ? { ...item, localSourcePath: sourcePath } : item) }))
            const result = await window.workwise.importChatAttachment({ importId: id, sourcePath, threadId, workspace: workspaceRoot })
            update(scope, (value) => ({ ...value, attachments: value.attachments.map((item) => item.id === id ? { ...result.attachment, managedPath: result.managedPath, localSourcePath: sourcePath } : item) }))
          }
        } catch (error) {
          const message = t(attachmentImportErrorKey(error), { name: file.name })
          update(scope, (value) => ({ ...value, attachments: value.attachments.map((item) => item.id === id ? { ...item, state: 'failed', degradationReasons: [message] } : item) }))
        }
      }
    } catch (error) {
      update(scope, (value) => ({ ...value, error: professionalAttachmentError(error, t('engineeringAttachmentUnavailable')) }))
    } finally { update(scope, (value) => ({ ...value, uploading: false })) }
  }

  const retryAttachment = async (id: string): Promise<void> => {
    const attachment = draft.attachments.find((item) => item.id === id)
    if (!threadId || !isCurrentThread() || !attachment?.localSourcePath || attachment.state !== 'failed') return
    update(scope, (value) => ({ ...value, error: null, attachments: value.attachments.map((item) => item.id === id ? { ...item, state: 'parsing' } : item) }))
    try {
      const result = await window.workwise.importChatAttachment({ importId: id, sourcePath: attachment.localSourcePath, threadId, workspace: workspaceRoot })
      update(scope, (value) => ({ ...value, attachments: value.attachments.map((item) => item.id === id ? { ...result.attachment, managedPath: result.managedPath, localSourcePath: attachment.localSourcePath } : item) }))
    } catch (error) {
      const message = t(attachmentImportErrorKey(error), { name: attachment.name ?? id })
      update(scope, (value) => ({ ...value, attachments: value.attachments.map((item) => item.id === id ? { ...item, state: 'failed', degradationReasons: [message] } : item) }))
    }
  }

  const send = async (): Promise<void> => {
    if (!ready || !isCurrentThread() || draft.uploading) return
    if (draft.attachments.some((item) => item.state && !['ready', 'degraded'].includes(item.state))) {
      update(scope, (value) => ({ ...value, error: t('engineeringAttachmentNotReady') })); return
    }
    if (!draft.input.trim() && !draft.attachments.length && !selectedCapabilities.length) return
    const trimmed = draft.input.trim()
    const planCommand = parseGuiPlanCommand(trimmed)
    if (planCommand && !draft.attachments.length && !selectedCapabilities.length) {
      setMode('plan')
      if (planCommand.kind === 'open') {
        update(scope, (value) => ({ ...value, input: '', error: null }))
        return
      }
      const planRequest = planCommand.request.trim()
      if (planRequest) {
        const live = draft.liveViewState
        const livePreviewPath =
          live?.activePreviewFilePath && live.includePreviewFileInContext !== false
            ? live.activePreviewFilePath
            : undefined
        const liveEnvelope = live
          ? `\n\n[Current Left-Pane Workspace View: project="${live.projectName}", taskType="${live.taskType}"${live.scenarioId ? `, scenario="${live.scenarioId}"` : ''}${live.standardCode ? `, standard="${live.standardCode}"` : ''}, stage="${live.activeStepLabel || live.stageLabel}", domain="${live.activeDomain}"${live.activeDatasetId ? `, activeDatasetId="${live.activeDatasetId}"` : ''}${livePreviewPath ? `, activePreviewFile="${livePreviewPath}"` : ''}${live.summaryBadge ? `, status="${live.summaryBadge}"` : ''}]`
          : ''
        const sentPlan = await sendMessage(`${planRequest}${liveEnvelope}`, 'plan', {
          displayText: planRequest,
          reasoningEffort: composerReasoningEffortRequestValue(effort)
        })
        if (sentPlan) {
          update(scope, (value) => ({ ...value, input: value.input === draft.input ? '' : value.input, error: null }))
        }
        return
      }
    }
    if (replyQuestion && trimmed && !draft.attachments.length && !selectedCapabilities.length && typeof resolveUserInput === 'function') {
      if (submittingQuestionRef.current === replyQuestion.requestId) return
      submittingQuestionRef.current = replyQuestion.requestId
      const question = replyQuestion.questions[0]
      try {
        await resolveUserInput(replyQuestion.id, {
          kind: 'submit',
          answers: question
            ? [{ id: question.id, label: question.header || question.question, value: trimmed }]
            : []
        })
        update(scope, (value) => ({ ...value, input: value.input === draft.input ? '' : value.input, error: null }))
      } finally {
        if (submittingQuestionRef.current === replyQuestion.requestId) submittingQuestionRef.current = null
      }
      return
    }
    const text = trimmed || (selectedCapabilities.length ? `/${selectedCapabilities.map((item) => item.id).join(' /')}` : t('engineeringAttachmentOnlyPrompt'))
    const context = draft.evidenceContext ?? draft.viewContext
    const basePrompt = context?.typedEvidence
      ? `${text}\n\nSelected Survey evidence (reference only, not execution approval): ${JSON.stringify(context)}\nRead this exact typedEvidence using survey_read_evidence before answering. Do not substitute another record or execute a calculation. If unavailable or stale, report that limitation.`
      : context ? `${text}\n\nSelected Survey evidence (reference IDs only, not execution approval; resolve current records before answering): ${JSON.stringify(context)}\nRead these exact legacy selectors using survey_read_context before answering. This selection has no typedEvidence; do not invent a typed reference or pass it to survey_read_evidence. Preserve every supplied ID, revision, hash and row selector. Do not substitute another record or execute a calculation. If unavailable or stale, report that limitation.` : text
    const live = draft.liveViewState
    const livePreviewPath =
      live?.activePreviewFilePath && live.includePreviewFileInContext !== false
        ? live.activePreviewFilePath
        : undefined
    const liveEnvelope = live
      ? `\n\n[Current Left-Pane Workspace View: project="${live.projectName}", taskType="${live.taskType}"${live.scenarioId ? `, scenario="${live.scenarioId}"` : ''}${live.standardCode ? `, standard="${live.standardCode}"` : ''}, stage="${live.activeStepLabel || live.stageLabel}", domain="${live.activeDomain}"${live.activeDatasetId ? `, activeDatasetId="${live.activeDatasetId}"` : ''}${livePreviewPath ? `, activePreviewFile="${livePreviewPath}"` : ''}${live.summaryBadge ? `, status="${live.summaryBadge}"` : ''}]`
      : ''
    const prompt = `${basePrompt}${liveEnvelope}`
    const capabilityReferences = selectedCapabilities.map(({ kind, id }) => ({ kind, id }))
    const activeMode: 'agent' | 'plan' = mode === 'plan' ? 'plan' : 'agent'
    const sent = await sendMessage(prompt, activeMode, {
      displayText: text,
      attachments: draft.attachments, attachmentIds: draft.attachments.map((item) => item.id),
      ...(capabilityReferences.length ? { capabilityReferences } : {}),
      reasoningEffort: composerReasoningEffortRequestValue(effort)
    })
    if (sent) {
      if (selectedCapabilities.length) {
        setSelectedCapabilitiesByScope((prev) => ({ ...prev, [scope]: [] }))
      }
      update(scope, (value) => ({ ...value, input: value.input === draft.input ? '' : value.input, evidenceContext: value.evidenceContext === draft.evidenceContext ? undefined : value.evidenceContext, viewContext: draft.evidenceContext && value.viewContext === draft.evidenceContext ? undefined : value.viewContext, attachments: value.attachments.filter((item) => !draft.attachments.some((sentItem) => sentItem.id === item.id)), error: null }))
    }
  }

  const selected = draft.evidenceContext
  const typed = selected?.typedEvidence
  const typedIdentity = typed?.selector?.identity
  // Only semantic point names are user labels. Observation and diagnostic IDs
  // remain in the evidence envelope sent for exact record resolution.
  const pointLabel = selected?.pointId ?? (typedIdentity && typeof typedIdentity.pointId === 'string' ? typedIdentity.pointId : undefined)
  const evidenceLabel = pointLabel
    ?? (selected?.observationId ? t('surveySelectedObservation') : undefined)
    ?? (selected?.diagnosticCode ? t('surveyReviewNeeded') : undefined)
    ?? selected?.outputPath?.split(/[\\/]/).pop()
    ?? (selected?.metric === 'closure' ? t('surveyClosureReview') : selected?.metric === 'precision' ? t('surveyMaxPointError') : t('surveySelectedEvidenceCurrent'))

  const livePreviewFileName =
    draft.liveViewState?.activePreviewFilePath && draft.liveViewState.includePreviewFileInContext !== false
      ? draft.liveViewState.activePreviewFilePath.split(/[\\/]/).pop() ?? draft.liveViewState.activePreviewFilePath
      : null

  return <div className="min-w-0 w-full">
    {livePreviewFileName ? (
      <div
        role="status"
        data-testid="engineering-composer-preview-context"
        className="mb-1 flex items-center gap-2 rounded-lg border border-indigo-200/80 bg-indigo-50/70 px-2.5 py-1 text-[11px] text-indigo-800 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-200"
      >
        <span className="min-w-0 flex-1 truncate" title={draft.liveViewState?.activePreviewFilePath ?? undefined}>
          已关联当前预览文件：{livePreviewFileName}
        </span>
        <button
          type="button"
          aria-label="取消关联预览文件"
          className="shrink-0 font-medium text-indigo-700 hover:underline dark:text-indigo-300"
          onClick={() =>
            update(scope, (value) => ({
              ...value,
              liveViewState: value.liveViewState
                ? { ...value.liveViewState, includePreviewFileInContext: false }
                : undefined
            }))
          }
        >
          移除
        </button>
      </div>
    ) : null}
    {selected ? <div role="status" className="mb-1 flex items-center gap-2 px-2 text-[11px] text-ds-muted">
      <span className="min-w-0 flex-1 truncate" title={evidenceLabel}>{t('surveySelectedEvidence', { label: evidenceLabel ?? selected.section })}</span>
      <button type="button" aria-label={t('surveyClearEvidence')} className="shrink-0 text-accent" onClick={() => update(scope, value => ({ ...value, viewContext: value.viewContext === value.evidenceContext ? undefined : value.viewContext, evidenceContext: undefined }))}>{t('surveyClearEvidence')}</button>
    </div> : null}
    <FloatingComposer
      variant="compact" forceToolbarRow workspaceRootOverride={workspaceRoot}
      replyingToQuestion={Boolean(replyQuestion)}
      input={draft.input} setInput={(input) => update(scope, (value) => ({ ...value, input }))}
      mode={mode}
      setMode={setMode}
      busy={Boolean(threadId) && busy}
      runtimeReady={ready && Boolean(threadId)} hasActiveThread={Boolean(threadId)}
      unavailableReason={!ready ? unavailableReason : !projectId ? t('engineeringCreateProjectBind') : !threadId ? t('engineeringConversationPreparing') : undefined}
      composerModel={composerModel} composerPickList={composerPickList} composerModelGroups={composerModelGroups}
      composerProviderId={composerProviderId}
      composerReasoningEffort={effort} onComposerModelChange={setComposerModel} onComposerReasoningEffortChange={setEffort}
      hideModelPicker={false}
      executionSettings={executionSettings}
      executionSettingsApplying={executionApplying}
      onExecutionSettingsChange={executionSettings ? handleExecutionSettingsChange : undefined}
      skillCommands={skillCommands}
      selectedCapabilities={selectedCapabilities}
      onSelectCapability={selectCapability}
      onRemoveCapability={removeCapability}
      queuedMessages={threadId ? queuedMessages : []} onRemoveQueuedMessage={removeQueuedMessage}
      attachments={draft.attachments} attachmentUploadEnabled={runtimeInfo?.capabilities?.attachments?.available === true}
      attachmentAccept={`${SURVEY_FILE_ACCEPT},.pdf,.docx,.pptx,.md,.markdown,image/png,image/jpeg,image/gif,image/webp`}
      isAdditionalAttachment={isSurveyImportFile}
      attachmentUploadBusy={draft.uploading} attachmentUploadError={draft.error}
      onPickAttachments={(files) => void pickAttachments(files)}
      onRemoveAttachment={(id) => {
        const item = draft.attachments.find((attachment) => attachment.id === id)
        if (item?.state === 'parsing') void window.workwise.cancelChatAttachmentImport(id)
        update(scope, (value) => ({ ...value, attachments: value.attachments.filter((attachment) => attachment.id !== id) }))
      }}
      onRetryAttachment={(id) => void retryAttachment(id)}
      onSend={() => void send()} onInterrupt={(options) => { if (isCurrentThread()) void interrupt(options) }}
      onPlanCommand={() => setMode(mode === 'plan' ? 'agent' : 'plan')}
    /></div>
}
