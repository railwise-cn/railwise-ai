import type { ThreadRecord, ThreadStatus } from '../contracts/threads.js'
import type { CompactRequest, CompactResponse, StartTurnRequest, StartTurnResponse, Turn, TurnStatus } from '../contracts/turns.js'
import type { TurnItem } from '../contracts/items.js'
import { findCallableCapability, validateCallableCapabilityReferences, type CallableCapabilityCandidate } from './callable-capabilities.js'
import type { SkillSelections } from '../contracts/callable-capabilities.js'
import {
  sanitizeToolResultOutput,
  sanitizeTurnItemForPersistence
} from '../security/tool-persistence-security.js'
import type { UiActionAudit, UiActionStartResponse } from '../contracts/ui-actions.js'
import type { SessionStore } from '../ports/session-store.js'
import type { ThreadStore } from '../ports/thread-store.js'
import type { IdGenerator } from '../ports/id-generator.js'
import type { ApprovalGate } from '../ports/approval-gate.js'
import type { UserInputGate } from '../ports/user-input-gate.js'
import type { InflightTracker } from '../loop/inflight-tracker.js'
import type { SteeringQueue } from '../loop/steering-queue.js'
import { ContextCompactor, effectiveHistoryAfterLatestCompaction } from '../loop/context-compactor.js'
import { makeUserItem, makeAssistantTextItem, makeErrorItem, makeUiActionItem } from '../domain/item.js'
import { appendTurnItem, createTurnRecord, finishTurn, replaceTurnItem, startTurn as startTurnRecord } from '../domain/turn.js'
import { touchThread } from '../domain/thread.js'
import type { RuntimeEventRecorder } from './runtime-event-recorder.js'
import type { TurnTerminalReason } from '../contracts/events.js'
import type { TaskController } from './task-controller.js'
import { WorkspaceReferenceService } from './workspace-reference-service.js'

export type TurnServiceDeps = {
  threadStore: ThreadStore
  sessionStore: SessionStore
  events: RuntimeEventRecorder
  inflight: InflightTracker
  steering: SteeringQueue
  compactor: ContextCompactor
  ids: IdGenerator
  nowIso: () => string
  tasks?: TaskController
  resolveModelSelection?: (request: StartTurnRequest, thread: ThreadRecord) => Pick<StartTurnRequest, 'model' | 'providerId'>
  approvalGate?: ApprovalGate
  userInputGate?: UserInputGate
  workspaceReferences?: Pick<WorkspaceReferenceService, 'validateReferences'>
  validateSkillSelection?: (prompt: string, workspace: string, selectedIds?: readonly string[]) => Promise<void>
  callableCapabilities?: (request: StartTurnRequest, thread: ThreadRecord) => Promise<CallableCapabilityCandidate[]>
}

export const MAX_TERMINAL_TURN_IDS = 1_000

function persistentTurnItem(item: TurnItem): TurnItem {
  return sanitizeTurnItemForPersistence(item)
}

function persistentTurnItemPatch(patch: Partial<TurnItem>): Partial<TurnItem> {
  if (Object.prototype.hasOwnProperty.call(patch, 'arguments')) {
    const toolPatch = patch as Partial<Extract<TurnItem, { kind: 'tool_call' }>>
    return {
      ...patch,
      arguments: {},
      ...(toolPatch.argumentSummary ? { argumentSummary: toolPatch.argumentSummary } : {})
    } as Partial<TurnItem>
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'output')) {
    const resultPatch = patch as Partial<Extract<TurnItem, { kind: 'tool_result' }>>
    return {
      ...patch,
      output: sanitizeToolResultOutput(resultPatch.toolName ?? 'tool', resultPatch.output)
    } as Partial<TurnItem>
  }
  return patch
}

function terminalReason(
  status: Extract<TurnStatus, 'completed' | 'failed' | 'aborted'>,
  explicit?: TurnTerminalReason
): TurnTerminalReason {
  const fallback = status === 'completed' ? 'completed' : status === 'aborted' ? 'aborted' : 'error'
  if (!explicit) return fallback
  const valid = status === 'completed'
    ? explicit === 'completed'
    : status === 'aborted'
      ? explicit === 'aborted'
      : explicit === 'error' || explicit === 'blocked' || explicit === 'max_tokens' || explicit === 'response_interrupted'
  if (!valid) throw new Error(`terminal reason ${explicit} is incompatible with turn status ${status}`)
  return explicit
}

/**
 * Turn service: owns the turn lifecycle (start, finish, abort, steer,
 * compact). The service is the only place that emits turn lifecycle
 * events; the agent loop calls into it instead of mutating state
 * directly.
 */
export class TurnService {
  private admissionSuspended = false

  setAdmissionSuspended(suspended: boolean): void { this.admissionSuspended = suspended }

  async awaitPendingStarts(): Promise<void> { await Promise.allSettled([...this.startQueues.values()]) }

  private assertAdmission(): void {
    if (this.admissionSuspended) throw Object.assign(new Error('Runtime is preparing an update.'), { code: 'runtime_updating' })
  }

  private readonly deps: TurnServiceDeps
  private readonly workspaceReferences: Pick<WorkspaceReferenceService, 'validateReferences'>
  private readonly inflightTurns = new Map<string, AbortController>()
  private readonly terminalTurns = new Set<string>()
  private readonly threadMutationQueues = new Map<string, Promise<void>>()
  private readonly startQueues = new Map<string, Promise<void>>()
  private reservedTurnStarts = 0

  constructor(deps: TurnServiceDeps) {
    this.deps = deps
    this.workspaceReferences = deps.workspaceReferences ?? new WorkspaceReferenceService()
  }

  private rememberTerminalTurn(turnId: string): boolean {
    if (this.terminalTurns.has(turnId)) return false
    this.terminalTurns.add(turnId)
    while (this.terminalTurns.size > MAX_TERMINAL_TURN_IDS) {
      const oldest = this.terminalTurns.values().next().value
      if (!oldest) break
      this.terminalTurns.delete(oldest)
    }
    return true
  }

  async validateSkillSelection(prompt: string, workspace: string): Promise<void> {
    await this.deps.validateSkillSelection?.(prompt, workspace)
  }

  async validateCapabilitySelection(request: StartTurnRequest, thread: ThreadRecord): Promise<SkillSelections> {
    if (!request.capabilityReferences?.length) return []
    const current = await this.deps.callableCapabilities?.(request, thread) ?? []
    validateCallableCapabilityReferences(request.capabilityReferences, current)
    const selected = [...new Map(request.capabilityReferences.filter(reference => reference.kind === 'skill')
      .map(reference => [reference.id, reference])).values()]
    if (!selected.length) return []
    await this.deps.validateSkillSelection?.(request.displayText ?? request.prompt, thread.workspace, selected.map(reference => reference.id))
    return selected.map(reference => ({ id: reference.id, name: findCallableCapability(current, reference)!.choice.label }))
  }

  async startTurn(input: {
    threadId: string
    request: StartTurnRequest
    externalTaskProvider?: 'dingtalk' | 'lark'
    engineeringExecution?: boolean
    engineeringPlanId?: string
    continuationTaskId?: string
    assertMayStart?: () => void
  }): Promise<StartTurnResponse> {
    this.assertAdmission()
    const previous = this.startQueues.get(input.threadId) ?? Promise.resolve()
    const run = previous.catch(() => undefined).then(() => this.startTurnInternal(input))
    const guard = run.then(() => undefined, () => undefined)
    this.startQueues.set(input.threadId, guard)
    try {
      return await run
    } finally {
      if (this.startQueues.get(input.threadId) === guard) this.startQueues.delete(input.threadId)
    }
  }

  /**
   * Records a deterministic user/assistant exchange without reserving model
   * execution, creating a TaskRun, or exposing the turn to AgentLoop.
   * Engineering uses this for an awaiting-approval Typed Plan so the goal and
   * plan summary survive restart while tool side effects remain impossible.
   */
  async recordCompletedTurn(input: {
    threadId: string
    userText: string
    assistantText: string
    idempotencyKey: string
  }): Promise<{ threadId: string; turnId: string; userMessageItemId: string; assistantMessageItemId: string }> {
    const previous = this.startQueues.get(input.threadId) ?? Promise.resolve()
    const run = previous.catch(() => undefined).then(() => this.recordCompletedTurnInternal(input))
    const guard = run.then(() => undefined, () => undefined)
    this.startQueues.set(input.threadId, guard)
    try {
      return await run
    } finally {
      if (this.startQueues.get(input.threadId) === guard) this.startQueues.delete(input.threadId)
    }
  }

  /** Conversation receipts are durable history, not model execution Turns. */
  async recordCommandExchange(input: {threadId:string;commandId:string;userText?:string;assistantText:string;createdAt:string;capabilityCard?:import('../contracts/items.js').AssistantTextTurnItem['capabilityCard'];intentCard?:import('../contracts/items.js').TaskIntentCard;userAttachmentIds?:Parameters<typeof makeUserItem>[0]['attachmentIds'];userWorkspaceReferences?:Parameters<typeof makeUserItem>[0]['workspaceReferences'];userSkillSelections?:SkillSelections}): Promise<void> {
    const turnId=`command_${input.commandId}`
    const existing = new Set((await this.deps.sessionStore.loadItems(input.threadId)).map(item=>item.id))
    const recorded = new Set((await this.deps.sessionStore.loadEventsSince(input.threadId,0)).filter(event=>event.kind==='item_created').map(event=>'itemId' in event?event.itemId:undefined))
    const items = [
      ...(input.userText !== undefined ? [makeUserItem({ id: `item_${turnId}_user`, turnId, threadId: input.threadId,
        text: input.userText, attachmentIds: input.userAttachmentIds, workspaceReferences: input.userWorkspaceReferences,
        skillSelections: input.userSkillSelections })] : []),
      makeAssistantTextItem({ id: `item_${turnId}_receipt`, turnId, threadId: input.threadId, text: input.assistantText, status: 'completed' })
    ]
    for(const value of items) {
      const item={...value,conversationReceiptId:turnId,createdAt:input.createdAt,finishedAt:input.createdAt,...(value.kind==='assistant_text'&&input.capabilityCard?{capabilityCard:input.capabilityCard}:{}),...(value.kind==='assistant_text'&&input.intentCard?{intentCard:input.intentCard}:{})}
      if (!existing.has(item.id)) await this.deps.sessionStore.appendItem(input.threadId,item)
      if (!recorded.has(item.id)) await this.deps.events.record({kind:'item_created',threadId:input.threadId,turnId,itemId:item.id,item})
    }
    // Replay may find both JSONL items already durable after a crash before
    // the summary index was updated. Reconcile before acknowledging outbox.
    await this.deps.threadStore.refreshConversationSummary?.(input.threadId)
  }

  private async recordCompletedTurnInternal(input: {
    threadId: string
    userText: string
    assistantText: string
    idempotencyKey: string
  }): Promise<{ threadId: string; turnId: string; userMessageItemId: string; assistantMessageItemId: string }> {
    const thread = await this.deps.threadStore.get(input.threadId)
    if (!thread) throw new Error(`thread not found: ${input.threadId}`)
    const idempotencyKey = input.idempotencyKey.trim()
    const existing = thread.turns.find((turn) => turn.idempotencyKey === idempotencyKey)
    if (existing) {
      const userItem = existing.items.find((item) => item.kind === 'user_message')
      const assistantItem = existing.items.find((item) => item.kind === 'assistant_text')
      if (
        !userItem || !assistantItem ||
        userItem.text !== input.userText || assistantItem.text !== input.assistantText
      ) {
        throw Object.assign(new Error('idempotency key is already bound to a different completed turn'), {
          code: 'idempotency_conflict'
        })
      }
      return {
        threadId: input.threadId,
        turnId: existing.id,
        userMessageItemId: userItem.id,
        assistantMessageItemId: assistantItem.id
      }
    }
    if (thread.turns.some((turn) => turn.status === 'running')) {
      throw Object.assign(new Error('a turn is already running for this thread'), {
        code: 'turn_in_progress'
      })
    }

    const now = this.deps.nowIso()
    const turnId = this.deps.ids.next('turn')
    const userItemId = `item_${turnId}_user`
    const assistantItemId = `item_${turnId}_assistant`
    const userItem = {
      ...makeUserItem({
        id: userItemId,
        turnId,
        threadId: input.threadId,
        text: input.userText
      }),
      createdAt: now,
      finishedAt: now
    } as TurnItem
    const assistantItem = {
      ...makeAssistantTextItem({
        id: assistantItemId,
        turnId,
        threadId: input.threadId,
        text: input.assistantText,
        status: 'completed'
      }),
      createdAt: now,
      finishedAt: now
    } as TurnItem
    const completedTurn = finishTurn(
      appendTurnItem(
        appendTurnItem(createTurnRecord({
          id: turnId,
          threadId: input.threadId,
          prompt: input.userText,
          idempotencyKey,
          createdAt: now,
          status: 'completed'
        }), userItem),
        assistantItem
      ),
      'completed',
      now
    )

    await this.upsertThread(input.threadId, (current) => ({
      ...touchThread(current, now),
      status: current.turns.some((turn) => turn.status === 'running') ? 'running' : 'idle',
      turns: [...current.turns, completedTurn]
    }))
    await this.deps.sessionStore.appendItem(input.threadId, userItem)
    await this.deps.sessionStore.appendItem(input.threadId, assistantItem)
    await this.deps.events.record({ kind: 'turn_started', threadId: input.threadId, turnId })
    await this.deps.events.record({
      kind: 'item_created',
      threadId: input.threadId,
      turnId,
      itemId: userItem.id,
      item: userItem
    })
    await this.deps.events.record({
      kind: 'item_created',
      threadId: input.threadId,
      turnId,
      itemId: assistantItem.id,
      item: assistantItem
    })
    await this.deps.events.record({
      kind: 'turn_completed',
      threadId: input.threadId,
      turnId,
      reason: 'completed'
    })
    this.rememberTerminalTurn(turnId)
    return {
      threadId: input.threadId,
      turnId,
      userMessageItemId: userItem.id,
      assistantMessageItemId: assistantItem.id
    }
  }

  /**
   * Starts a Runtime-validated structured UI action. Unlike startTurn it
   * records no generic user_message: the completed ui_action audit item is
   * the sole user-originated input for this turn.
   */
  async startUiActionTurn(input: {
    threadId: string
    action: UiActionAudit
    idempotencyKey: string
  }): Promise<UiActionStartResponse> {
    const previous = this.startQueues.get(input.threadId) ?? Promise.resolve()
    const run = previous.catch(() => undefined).then(() => this.startUiActionTurnInternal(input))
    const guard = run.then(() => undefined, () => undefined)
    this.startQueues.set(input.threadId, guard)
    try {
      return await run
    } finally {
      if (this.startQueues.get(input.threadId) === guard) this.startQueues.delete(input.threadId)
    }
  }

  private async startUiActionTurnInternal(input: {
    threadId: string
    action: UiActionAudit
    idempotencyKey: string
  }): Promise<UiActionStartResponse> {
    const thread = await this.deps.threadStore.get(input.threadId)
    if (!thread) throw new Error(`thread not found: ${input.threadId}`)
    const idempotencyKey = input.idempotencyKey.trim()
    const existing = thread.turns.find((turn) => turn.idempotencyKey === idempotencyKey)
    if (existing) {
      const item = existing.items.find((candidate) => candidate.kind === 'ui_action')
      if (!item || item.kind !== 'ui_action') {
        throw Object.assign(new Error('idempotency key is already bound to a non-UI turn'), {
          code: 'idempotency_conflict'
        })
      }
      if (
        item.messageId !== input.action.messageId ||
        item.blockId !== input.action.blockId ||
        item.actionId !== input.action.actionId ||
        item.specFingerprint !== input.action.specFingerprint ||
        item.nodeId !== input.action.nodeId ||
        item.nodeType !== input.action.nodeType ||
        item.fieldName !== input.action.fieldName ||
        item.value !== input.action.value
      ) {
        throw Object.assign(new Error('idempotency key is already bound to a different UI action'), {
          code: 'idempotency_conflict'
        })
      }
      return { threadId: input.threadId, turnId: existing.id, uiActionItemId: item.id }
    }
    const consumed = thread.turns.some((turn) =>
      Boolean(turn.idempotencyKey) &&
      turn.items.some((item) =>
        item.kind === 'ui_action' &&
        item.messageId === input.action.messageId &&
        item.blockId === input.action.blockId &&
        item.actionId === input.action.actionId &&
        item.specFingerprint === input.action.specFingerprint
      )
    )
    if (consumed) {
      throw Object.assign(new Error('the requested UI action has already been consumed'), {
        code: 'ui_action_consumed'
      })
    }
    if (thread.turns.some((turn) => turn.status === 'running')) {
      throw Object.assign(new Error('a turn is already running for this thread'), {
        code: 'turn_in_progress'
      })
    }
    const sourceTurn = thread.turns.find(turn => turn.items.some(item => item.id === input.action.messageId && item.kind === 'assistant_text'))
    if (!sourceTurn) {
      throw Object.assign(new Error('UI action source turn not found'), { code: 'ui_action_not_found' })
    }
    let taskRequest: StartTurnRequest = {
      prompt: uiActionTaskLabel(input.action),
      idempotencyKey,
      model: sourceTurn.model,
      providerId: sourceTurn.providerId,
      reasoningEffort: sourceTurn.reasoningEffort
    }
    if (this.deps.resolveModelSelection) {
      taskRequest = { ...taskRequest, ...this.deps.resolveModelSelection(taskRequest, thread) }
    }
    const releaseReservation = this.reserveTurnSlot()
    let turnId: string | undefined
    let persisted = false

    try {
      turnId = this.deps.ids.next('turn')
      this.terminalTurns.delete(turnId)
      const turn = createTurnRecord({
        id: turnId,
        threadId: input.threadId,
        prompt: '',
        idempotencyKey,
        model: taskRequest.model,
        providerId: taskRequest.providerId,
        reasoningEffort: taskRequest.reasoningEffort,
        uiAction: input.action
      })
      const actionItem = makeUiActionItem({
        id: `item_${turnId}_ui_action`,
        turnId,
        threadId: input.threadId,
        action: input.action,
        createdAt: this.deps.nowIso()
      })
      const controller = new AbortController()
      await this.upsertThread(input.threadId, (current) => ({
        ...touchThread(current, this.deps.nowIso()),
        status: 'running',
        turns: [...current.turns, startTurnRecord(appendTurnItem(turn, actionItem))]
      }))
      persisted = true
      await this.deps.sessionStore.appendItem(input.threadId, actionItem)
      await this.deps.events.record({
        kind: 'ui_action',
        threadId: input.threadId,
        turnId,
        itemId: actionItem.id,
        item: actionItem
      })
      await this.deps.events.record({
        kind: 'turn_started',
        threadId: input.threadId,
        turnId
      })
      await this.deps.events.record({
        kind: 'item_created',
        threadId: input.threadId,
        turnId,
        itemId: actionItem.id,
        item: actionItem
      })
      this.inflightTurns.set(turnId, controller)
      this.deps.inflight.begin({ id: turnId, kind: 'model', threadId: input.threadId, turnId })
      this.deps.steering.setTurn(turnId)
      this.deps.tasks?.ensureTask({
        thread,
        turnId,
        ...(this.deps.tasks.activeTask(thread.id)?.activeTurnId === sourceTurn.id ? {continuationTaskId:this.deps.tasks.activeTask(thread.id)!.id} : {}),
        // This is internal task metadata only. The model receives the
        // persisted structured ui_action item, never this label as a user
        // message or turn prompt.
        request: taskRequest
      })
      return { threadId: input.threadId, turnId, uiActionItemId: actionItem.id }
    } catch (error) {
      if (persisted && turnId) {
        await this.compensateTurnStartFailure(input.threadId, turnId, error)
      }
      throw error
    } finally {
      releaseReservation()
    }
  }

  private async startTurnInternal(input: {
    threadId: string
    request: StartTurnRequest
    externalTaskProvider?: 'dingtalk' | 'lark'
    engineeringExecution?: boolean
    engineeringPlanId?: string
    continuationTaskId?: string
    assertMayStart?: () => void
  }): Promise<StartTurnResponse> {
    this.assertAdmission()
    const thread = await this.deps.threadStore.get(input.threadId)
    if (!thread) throw new Error(`thread not found: ${input.threadId}`)
    if (input.request.taskIntent === 'status') throw Object.assign(new Error('Use task-commands status to read a task without starting a Turn.'), { code: 'task_intent_required' })
    const idempotencyKey = input.request.idempotencyKey?.trim()
    if (idempotencyKey) {
      const existing = thread.turns.find((turn) => turn.idempotencyKey === idempotencyKey)
      if (existing) {
        const userItem = existing.items.find((item) => item.kind === 'user_message')
        if (!userItem) {
          throw Object.assign(new Error('idempotency key is already bound to a UI action'), {
            code: 'idempotency_conflict'
          })
        }
        if (!sameIdempotentTurnRequest(existing, input.request, input.externalTaskProvider)) {
          throw Object.assign(new Error('idempotency key is already bound to a different Turn request'), {
            code: 'idempotency_conflict'
          })
        }
        return {
          threadId: input.threadId,
          turnId: existing.id,
          userMessageItemId: userItem.id
        }
      }
    }
    if (thread.turns.some((turn) => turn.status === 'running')) {
      throw Object.assign(new Error('a turn is already running for this thread'), {
        code: 'turn_in_progress'
      })
    }
    await this.validateSkillSelection(input.request.displayText ?? input.request.prompt, thread.workspace)
    const skillSelections = await this.validateCapabilitySelection(input.request, thread)
    const selection = this.deps.tasks?.continuationSelection(thread, input.request, input.engineeringExecution, input.continuationTaskId)
    const engineeringPlanId = input.engineeringPlanId ?? selection?.engineeringPlanId
    input = { ...input, engineeringPlanId, engineeringExecution: input.engineeringExecution || Boolean(engineeringPlanId) }
    input = { ...input, request: { ...input.request,
      model: input.request.model ?? selection?.model,
      providerId: input.request.providerId ?? selection?.providerId,
      reasoningEffort: input.request.reasoningEffort ?? selection?.reasoningEffort
    } }
    if (this.deps.resolveModelSelection) {
      input = { ...input, request: { ...input.request, ...this.deps.resolveModelSelection(input.request, thread) } }
    }
    const releaseReservation = this.reserveTurnSlot()
    let turnId: string | undefined
    let persisted = false
    try {
      const workspaceReferences = input.request.workspaceReferences?.length
        ? await this.workspaceReferences.validateReferences(
            thread.workspace,
            input.request.workspaceReferences
          )
        : []
      input.assertMayStart?.()
      turnId = this.deps.ids.next('turn')
      this.terminalTurns.delete(turnId)
      const turn = createTurnRecord({
      id: turnId,
      threadId: input.threadId,
      prompt: input.request.prompt,
      externalTaskProvider: input.externalTaskProvider,
      engineeringExecution: input.engineeringExecution,
      engineeringPlanId: input.engineeringPlanId,
      model: input.request.model,
      providerId: input.request.providerId,
      reasoningEffort: input.request.reasoningEffort,
      attachmentIds: input.request.attachmentIds ?? [],
      workspaceReferences,
      capabilityReferences: input.request.capabilityReferences,
      guiPlan: input.request.guiPlan,
      guiDesign: input.request.guiDesign,
      guiPptx: input.request.guiPptx,
      mode: input.request.mode,
      disableUserInput: input.request.disableUserInput,
      idempotencyKey
      })
      const continuingTask = input.continuationTaskId ? this.deps.tasks?.activeTask(input.threadId) : undefined
      if (continuingTask && continuingTask.id === input.continuationTaskId) {
        const previousTurn = thread.turns.find(candidate => candidate.id === continuingTask.activeTurnId)
        turn.activeSkillIds = [...(previousTurn?.activeSkillIds ?? [])]
      }
      const userItem = makeUserItem({
      id: `item_${turnId}_user`,
      turnId,
      threadId: input.threadId,
      text: input.request.prompt,
      displayText: input.request.displayText,
      attachmentIds: input.request.attachmentIds ?? [],
      workspaceReferences,
      skillSelections
      })
      const controller = new AbortController()
      await this.upsertThread(input.threadId, (current) => ({
      ...touchThread(current, this.deps.nowIso()),
      status: 'running',
      ...(input.request.approvalPolicy !== undefined
        ? { approvalPolicy: input.request.approvalPolicy }
        : {}),
      ...(input.request.sandboxMode !== undefined
        ? { sandboxMode: input.request.sandboxMode }
        : {}),
      turns: [...current.turns, startTurnRecord(appendTurnItem(turn, userItem))]
      }))
      persisted = true
      await this.deps.sessionStore.appendItem(input.threadId, userItem)
      await this.deps.events.record({
      kind: 'turn_started',
      threadId: input.threadId,
      turnId
      })
      await this.deps.events.record({
      kind: 'item_created',
      threadId: input.threadId,
      turnId,
      itemId: userItem.id,
      item: userItem
      })
      this.inflightTurns.set(turnId, controller)
      this.deps.inflight.begin({
      id: turnId,
      kind: 'model',
      threadId: input.threadId,
      turnId
      })
      this.deps.steering.setTurn(turnId)
      input.assertMayStart?.()
      this.deps.tasks?.ensureTask({ thread, turnId, request: input.request, engineeringExecution: input.engineeringExecution, engineeringPlanId: input.engineeringPlanId, continuationTaskId: input.continuationTaskId })
      return { threadId: input.threadId, turnId, userMessageItemId: userItem.id }
    } catch (error) {
      if (persisted && turnId) {
        await this.compensateTurnStartFailure(input.threadId, turnId, error)
      }
      throw error
    } finally {
      releaseReservation()
    }
  }

  async steerTurn(input: { threadId: string; turnId: string; text: string; inputId?: string }): Promise<void> {
    const thread = await this.deps.threadStore.get(input.threadId)
    const turn = thread?.turns.find(candidate => candidate.id === input.turnId)
    if (!turn || turn.status !== 'running') {
      throw Object.assign(new Error('turn is no longer accepting steering'), { code: 'invalid_state' })
    }
    this.deps.steering.enqueueEntry(input.turnId, input.text, input.inputId)
    await this.deps.events.record({
      kind: 'turn_steered',
      threadId: input.threadId,
      turnId: input.turnId,
      text: input.text
    })
  }

  async interruptTurn(input: { threadId: string; turnId: string; discard?: boolean; preserveTask?: boolean; reason?: string }): Promise<{ status: TurnStatus }> {
    if (!this.rememberTerminalTurn(input.turnId)) return { status: 'aborted' }
    try {
      const controller = this.inflightTurns.get(input.turnId)
      if (controller) controller.abort(input.reason ?? 'operation_cancelled')
      this.deps.approvalGate?.expireTurn(input.turnId, 'operation_cancelled')
      for (const pending of this.deps.userInputGate?.pending(input.threadId) ?? []) {
        if (pending.turnId === input.turnId) {
          this.deps.userInputGate?.resolve(pending.id, { status: 'cancelled' })
        }
      }
      this.deps.steering.clear(input.turnId)
      this.inflightTurns.delete(input.turnId)
      this.deps.inflight.end(input.turnId)
      if (!input.preserveTask) this.deps.tasks?.cancel(input.threadId, '用户取消了任务。')
      await this.deps.events.record({
        kind: 'turn_aborted',
        threadId: input.threadId,
        turnId: input.turnId,
        reason: 'aborted'
      })
      if (input.discard) {
        await this.discardTurnItems(input.threadId, input.turnId)
      } else {
        await this.finalizePersistedOpenItems(input.threadId, input.turnId, 'aborted')
      }
      await this.upsertThread(input.threadId, (current) => {
        const turn = current.turns.find((t) => t.id === input.turnId)
        if (!turn) return current
        const next = current.turns.map((t) =>
          t.id === input.turnId
            ? this.finalizeOpenItems(
                finishTurn(input.discard ? { ...t, items: this.keepUserItems(t.items) } : t, 'aborted'),
                'aborted'
              )
            : t
        )
        return { ...touchThread(current, this.deps.nowIso()), turns: next, status: 'idle' }
      })
      return { status: 'aborted' }
    } catch (error) {
      this.terminalTurns.delete(input.turnId)
      throw error
    }
  }

  async compact(input: { threadId: string; turnId?: string; request: CompactRequest }): Promise<CompactResponse> {
    const thread = await this.deps.threadStore.get(input.threadId)
    if (!thread) throw new Error(`thread not found: ${input.threadId}`)
    const turnId = input.turnId ?? thread.turns[thread.turns.length - 1]?.id ?? this.deps.ids.next('turn')
    const items = await this.deps.sessionStore.loadItems(input.threadId)
    const history = effectiveHistoryAfterLatestCompaction(items).filter(
      (item) => item.kind !== 'error' && (item.kind !== 'compaction' || item.replacedTokens > 0)
    )
    const prefix = {
      systemPrompt: '',
      tools: [],
      pinnedConstraints: ['user: preserve recent turns'],
      fewShots: [],
      fingerprint: 'compact',
      revision: 0
    }
    const result = this.deps.compactor.compact({
      threadId: input.threadId,
      turnId,
      history,
      prefix,
      budgetTokens: input.request.budgetTokens,
      reason: input.request.reason
    })
    if (result.replacedTokens > 0) {
      await this.appendItem(input.threadId, result.summaryItem)
    }
    await this.deps.events.record({
      kind: 'compaction_completed',
      threadId: input.threadId,
      turnId,
      itemId: result.summaryItem.id,
      summary: result.summaryItem.kind === 'compaction' ? result.summaryItem.summary : '',
      replacedTokens: result.replacedTokens,
      pinnedConstraints: prefix.pinnedConstraints,
      ...(result.summaryItem.kind === 'compaction' && result.summaryItem.sourceDigest
        ? { sourceDigest: result.summaryItem.sourceDigest }
        : {}),
      ...(result.summaryItem.kind === 'compaction' && result.summaryItem.digestMarker
        ? { digestMarker: result.summaryItem.digestMarker }
        : {}),
      ...(result.summaryItem.kind === 'compaction' && result.summaryItem.sourceItemIds
        ? { sourceItemIds: result.summaryItem.sourceItemIds }
        : {})
    })
    return {
      threadId: input.threadId,
      replacedTokens: result.replacedTokens,
      summary: result.summaryItem.kind === 'compaction' ? result.summaryItem.summary : '',
      pinnedConstraints: prefix.pinnedConstraints,
      ...(result.summaryItem.kind === 'compaction' && result.summaryItem.sourceDigest
        ? { sourceDigest: result.summaryItem.sourceDigest }
        : {}),
      ...(result.summaryItem.kind === 'compaction' && result.summaryItem.digestMarker
        ? { digestMarker: result.summaryItem.digestMarker }
        : {}),
      ...(result.summaryItem.kind === 'compaction' && result.summaryItem.sourceItemIds
        ? { sourceItemIds: result.summaryItem.sourceItemIds }
        : {})
    }
  }

  /**
   * Persist a final turn state (running -> completed/failed/aborted).
   * Called by the agent loop when a model stream finishes.
   */
  async finishTurn(input: {
    threadId: string
    turnId: string
    status: Extract<TurnStatus, 'completed' | 'failed' | 'aborted'>
    reason?: TurnTerminalReason
    error?: string
    errorCode?: string
  }): Promise<void> {
    if (!this.rememberTerminalTurn(input.turnId)) return
    try {
    this.inflightTurns.delete(input.turnId)
    this.deps.inflight.end(input.turnId)
    this.deps.steering.clear(input.turnId)
    await this.finalizePersistedOpenItems(input.threadId, input.turnId, input.status)
    await this.upsertThread(input.threadId, (current) => {
      const next = current.turns.map((t) => {
        if (t.id !== input.turnId) return t
        const finished = this.finalizeOpenItems(finishTurn(t, input.status), input.status)
        return input.error ? { ...finished, error: input.error } : finished
      })
      return { ...touchThread(current, this.deps.nowIso()), turns: next, status: 'idle' }
    })
    await this.deps.events.record({
      kind: input.status === 'completed' ? 'turn_completed' : input.status === 'aborted' ? 'turn_aborted' : 'turn_failed',
      threadId: input.threadId,
      turnId: input.turnId,
      reason: terminalReason(input.status, input.reason),
      ...(input.error ? { message: input.error } : {}),
      ...(input.errorCode ? { code: input.errorCode } : {})
    })
    if (input.error) {
      await this.appendItem(input.threadId, makeErrorItem({
        id: `item_${input.turnId}_error`,
        turnId: input.turnId,
        threadId: input.threadId,
        message: input.error,
        ...(input.errorCode ? { code: input.errorCode } : {})
      }))
    }
    } catch (error) {
      this.terminalTurns.delete(input.turnId)
      throw error
    }
  }

  getAbortController(turnId: string): AbortSignal | undefined {
    return this.inflightTurns.get(turnId)?.signal
  }

  abortTurn(turnId: string, reason = 'operation_cancelled'): boolean {
    const controller = this.inflightTurns.get(turnId)
    if (!controller || controller.signal.aborted) return false
    controller.abort(reason)
    return true
  }

  abortAll(reason = 'application_exit'): number {
    let count = 0
    for (const [turnId, controller] of this.inflightTurns) {
      if (controller.signal.aborted) continue
      controller.abort(reason)
      count += 1
      this.deps.inflight.end(turnId)
    }
    return count
  }

  async getTurn(threadId: string, turnId: string): Promise<Turn | null> {
    const thread = await this.deps.threadStore.get(threadId)
    return thread?.turns.find((turn) => turn.id === turnId) ?? null
  }

  async updateTurnMetadata(
    threadId: string,
    turnId: string,
    patch: Pick<
      Partial<Turn>,
      | 'executionGrant'
      | 'hostShellAuthorizations'
      | 'activeSkillIds'
      | 'injectedMemoryIds'
      | 'skillInjectionBytes'
      | 'toolCatalogFingerprint'
      | 'toolCatalogToolCount'
      | 'toolCatalogDrift'
    >
  ): Promise<void> {
    await this.upsertThread(threadId, (current) => ({
      ...current,
      turns: current.turns.map((turn) =>
        turn.id === turnId
          ? {
              ...turn,
              ...(patch.executionGrant ? { executionGrant: patch.executionGrant } : {}),
              ...(patch.hostShellAuthorizations ? { hostShellAuthorizations: [...new Map([...(turn.hostShellAuthorizations ?? []), ...patch.hostShellAuthorizations].map(value => [value.id, value])).values()] } : {}),
              ...(patch.activeSkillIds ? { activeSkillIds: [...patch.activeSkillIds] } : {}),
              ...(patch.injectedMemoryIds ? { injectedMemoryIds: [...patch.injectedMemoryIds] } : {}),
              ...(patch.skillInjectionBytes !== undefined ? { skillInjectionBytes: patch.skillInjectionBytes } : {}),
              ...(patch.toolCatalogFingerprint ? { toolCatalogFingerprint: patch.toolCatalogFingerprint } : {}),
              ...(patch.toolCatalogToolCount !== undefined ? { toolCatalogToolCount: patch.toolCatalogToolCount } : {}),
              ...(patch.toolCatalogDrift !== undefined ? { toolCatalogDrift: patch.toolCatalogDrift } : {})
            }
          : turn
      )
    }))
  }

  /**
   * Apply a tool or assistant item to the current turn. The agent loop
   * calls this after each chunk so SSE consumers see live updates.
   */
  async applyItem(threadId: string, item: TurnItem): Promise<void> {
    // Tool arguments are execution-private. Thread reads and SSE replay use
    // the same persisted projection, so enforce the boundary in one place
    // regardless of which Runtime component produced the item.
    const persistedItem = persistentTurnItem(item)
    await this.appendItem(threadId, persistedItem)
    await this.deps.events.record({
      kind: 'item_created',
      threadId,
      turnId: persistedItem.turnId,
      itemId: persistedItem.id,
      item: persistedItem
    })
  }

  async updateItem(
    threadId: string,
    itemId: string,
    patch: Partial<TurnItem>
  ): Promise<TurnItem | null> {
    const persistedPatch = persistentTurnItemPatch(patch)
    const updatedInSession = await this.deps.sessionStore.updateItem(threadId, itemId, persistedPatch)
    const updatedItems: TurnItem[] = []
    await this.upsertThread(threadId, (current) => {
      const turns = current.turns.map((turn) => {
        const existing = turn.items.find((item) => item.id === itemId)
        if (!existing) return turn
        const updatedItem = persistentTurnItem({ ...existing, ...persistedPatch } as TurnItem)
        updatedItems[0] = updatedItem
        return replaceTurnItem(turn, itemId, updatedItem)
      })
      return { ...current, turns }
    })
    const updated = updatedItems[0] ?? updatedInSession
    if (!updated) return null
    await this.deps.events.record({
      kind: 'item_updated',
      threadId,
      turnId: updated.turnId,
      itemId: updated.id,
      item: updated
    })
    return updated
  }

  private async appendItem(threadId: string, item: TurnItem): Promise<void> {
    await this.deps.sessionStore.appendItem(threadId, item)
    await this.upsertThread(threadId, (current) => {
      const turn = current.turns.find((t) => t.id === item.turnId)
      if (!turn) return current
      const nextTurn = appendTurnItem(turn, item)
      const turns = current.turns.map((t) => (t.id === item.turnId ? nextTurn : t))
      return { ...current, turns }
    })
  }

  private reserveTurnSlot(): () => void {
    if (this.inflightTurns.size + this.reservedTurnStarts >= 4) {
      throw Object.assign(new Error('the application turn concurrency limit has been reached'), {
        code: 'resource_limit'
      })
    }
    this.reservedTurnStarts += 1
    let released = false
    return () => {
      if (released) return
      released = true
      this.reservedTurnStarts -= 1
    }
  }

  /**
   * A Turn is written before its session/event fan-out. If that fan-out
   * fails, leave an explicit terminal record instead of a non-runnable
   * `running` Turn that blocks every later request on the thread.
   */
  private async compensateTurnStartFailure(
    threadId: string,
    turnId: string,
    error: unknown
  ): Promise<void> {
    const message = error instanceof Error ? error.message : String(error)
    this.rememberTerminalTurn(turnId)
    this.inflightTurns.delete(turnId)
    this.deps.inflight.end(turnId)
    this.deps.steering.clear(turnId)
    try {
      await this.upsertThread(threadId, (current) => {
        const turns = current.turns.map((turn) =>
          turn.id === turnId
            ? {
                // The turn was persisted before its start fan-out completed.
                // It is terminal bookkeeping, not a successfully claimed
                // idempotent request, so a retry must be allowed to create a
                // fresh runnable turn with the same key.
                ...this.finalizeOpenItems(finishTurn(turn, 'failed'), 'failed'),
                idempotencyKey: undefined,
                error: message
              }
            : turn
        )
        const status = turns.some((turn) => turn.status === 'running') ? 'running' : 'idle'
        return { ...touchThread(current, this.deps.nowIso()), turns, status }
      })
    } catch {
      // The original start failure is more actionable. A later recovery pass
      // will still see this failed fan-out as an interrupted persisted turn.
    }
  }

  private async upsertThread(
    threadId: string,
    mutator: (current: ThreadRecord) => ThreadRecord
  ): Promise<void> {
    const previous = this.threadMutationQueues.get(threadId) ?? Promise.resolve()
    const run = previous.catch(() => undefined).then(async () => {
      const current = await this.deps.threadStore.get(threadId)
      if (!current) return
      const next = mutator(current)
      await this.deps.threadStore.upsert({ ...next, updatedAt: this.deps.nowIso() })
    })
    const guard = run.then(() => undefined, () => undefined)
    this.threadMutationQueues.set(threadId, guard)
    try {
      await run
    } finally {
      if (this.threadMutationQueues.get(threadId) === guard) {
        this.threadMutationQueues.delete(threadId)
      }
    }
  }

  private finalizeOpenItems(
    turn: Turn,
    status: Extract<TurnStatus, 'completed' | 'failed' | 'aborted'>
  ): Turn {
    const finishedAt = this.deps.nowIso()
    let changed = false
    const items = turn.items.map((item) => {
      const next = this.finalizeOpenItem(item, status, finishedAt)
      if (next !== item) changed = true
      return next
    })
    return changed ? { ...turn, items } : turn
  }

  private async discardTurnItems(threadId: string, turnId: string): Promise<void> {
    const items = await this.deps.sessionStore.loadItems(threadId)
    await this.deps.sessionStore.rewriteItems(
      threadId,
      items.filter((item) => item.turnId !== turnId || item.kind === 'user_message')
    )
  }

  private async finalizePersistedOpenItems(
    threadId: string,
    turnId: string,
    status: Extract<TurnStatus, 'completed' | 'failed' | 'aborted'>
  ): Promise<void> {
    const items = await this.deps.sessionStore.loadItems(threadId)
    const finishedAt = this.deps.nowIso()
    for (const item of items) {
      if (item.turnId !== turnId) continue
      const finalized = this.finalizeOpenItem(item, status, finishedAt)
      if (finalized === item) continue
      await this.updateItem(threadId, item.id, finalized)
    }
  }

  private keepUserItems(items: TurnItem[]): TurnItem[] {
    return items.filter((item) => item.kind === 'user_message')
  }

  private finalizeOpenItem(
    item: TurnItem,
    status: Extract<TurnStatus, 'completed' | 'failed' | 'aborted'>,
    finishedAt: string
  ): TurnItem {
    if (item.status !== 'pending' && item.status !== 'running') return item
    if (item.kind === 'approval') {
      return { ...item, status: 'expired', finishedAt }
    }
    if (item.kind === 'user_input') {
      return { ...item, status: 'cancelled', finishedAt }
    }
    const itemStatus = status === 'completed' ? 'completed' : status
    return { ...item, status: itemStatus, finishedAt } as TurnItem
  }
}

function uiActionTaskLabel(action: UiActionAudit): string {
  return `Structured UI action ${action.actionId} (${action.nodeType})`
}

function sameIdempotentTurnRequest(
  existing: {
    prompt: string
    externalTaskProvider?: 'dingtalk' | 'lark'
    model?: string
    providerId?: string
    reasoningEffort?: string
    attachmentIds: string[]
    workspaceReferences?: unknown
    capabilityReferences?: unknown
    guiPlan?: unknown
    guiDesign?: unknown
    guiPptx?: unknown
    mode?: string
    disableUserInput?: boolean
  },
  request: StartTurnRequest,
  externalTaskProvider?: 'dingtalk' | 'lark'
): boolean {
  // These fields are persisted on the Turn and define the work a retry would
  // execute. displayText is intentionally excluded because it is presentation
  // metadata and does not change the requested operation.
  return existing.prompt === request.prompt
    && (existing.externalTaskProvider ?? '') === (externalTaskProvider ?? '')
    && (request.model === undefined || existing.model === request.model)
    && (request.providerId === undefined || existing.providerId === request.providerId)
    && (request.reasoningEffort === undefined || (existing.reasoningEffort ?? 'auto') === request.reasoningEffort)
    && JSON.stringify(existing.attachmentIds ?? []) === JSON.stringify(request.attachmentIds ?? [])
    && JSON.stringify(existing.workspaceReferences ?? []) === JSON.stringify(request.workspaceReferences ?? [])
    && JSON.stringify(existing.capabilityReferences ?? []) === JSON.stringify(request.capabilityReferences ?? [])
    && JSON.stringify(existing.guiPlan ?? null) === JSON.stringify(request.guiPlan ?? null)
    && JSON.stringify(existing.guiDesign ?? null) === JSON.stringify(request.guiDesign ?? null)
    && JSON.stringify(existing.guiPptx ?? null) === JSON.stringify(request.guiPptx ?? null)
    && (existing.mode ?? '') === (request.mode ?? '')
    && Boolean(existing.disableUserInput) === Boolean(request.disableUserInput)
}
