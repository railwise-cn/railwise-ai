import type {
  GuiDesignContextJson,
  GuiPlanContextJson,
  GuiPptxContextJson,
  Turn,
  TurnReasoningEffort,
  TurnStatus
} from '../contracts/turns.js'
import type { ThreadMode } from '../contracts/threads.js'
import type { TurnItem } from '../contracts/items.js'
import type { WorkspaceReference } from '../contracts/workspace-references.js'
import type { UiActionAudit } from '../contracts/ui-actions.js'
import type { ExternalTaskProvider } from '../contracts/harness.js'
import type { CallableCapabilityReference } from '../contracts/callable-capabilities.js'

export type TurnEntity = Turn

export function createTurnRecord(input: {
  id: string
  threadId: string
  prompt: string
  externalTaskProvider?: ExternalTaskProvider
  model?: string
  providerId?: string
  engineeringExecution?: boolean
  engineeringPlanId?: string
  reasoningEffort?: TurnReasoningEffort
  attachmentIds?: string[]
  workspaceReferences?: WorkspaceReference[]
  capabilityReferences?: CallableCapabilityReference[]
  uiAction?: UiActionAudit
  guiPlan?: GuiPlanContextJson
  guiDesign?: GuiDesignContextJson
  guiPptx?: GuiPptxContextJson
  mode?: ThreadMode
  disableUserInput?: boolean
  idempotencyKey?: string
  createdAt?: string
  status?: TurnStatus
}): TurnEntity {
  const model = input.model?.trim()
  const reasoningEffort = normalizeReasoningEffort(input.reasoningEffort)
  return {
    id: input.id,
    threadId: input.threadId,
    status: input.status ?? 'queued',
    prompt: input.prompt,
    ...(input.externalTaskProvider ? { externalTaskProvider: input.externalTaskProvider } : {}),
    steering: [],
    items: [],
    attachmentIds: [...(input.attachmentIds ?? [])],
    workspaceReferences: [...(input.workspaceReferences ?? [])],
    ...(input.capabilityReferences?.length ? {
      capabilityReferences: input.capabilityReferences.map(reference => ({ ...reference }))
    } : {}),
    ...(input.uiAction ? { uiAction: input.uiAction } : {}),
    activeSkillIds: [],
    injectedMemoryIds: [],
    ...(model ? { model } : {}),
    ...(input.providerId ? { providerId: input.providerId } : {}),
    ...(input.engineeringExecution ? { engineeringExecution: true } : {}),
    ...(input.engineeringPlanId ? { engineeringPlanId: input.engineeringPlanId } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(input.guiPlan ? { guiPlan: input.guiPlan } : {}),
    ...(input.guiDesign ? { guiDesign: input.guiDesign } : {}),
    ...(input.guiPptx ? { guiPptx: input.guiPptx } : {}),
    ...(input.mode ? { mode: input.mode } : {}),
    ...(input.disableUserInput ? { disableUserInput: true } : {}),
    ...(input.idempotencyKey?.trim() ? { idempotencyKey: input.idempotencyKey.trim() } : {}),
    createdAt: input.createdAt ?? new Date().toISOString()
  }
}

function normalizeReasoningEffort(effort: TurnReasoningEffort | undefined): TurnReasoningEffort | undefined {
  return effort && effort !== 'auto' ? effort : undefined
}

export function appendTurnItem(turn: TurnEntity, item: TurnItem): TurnEntity {
  if (turn.items.some((existing) => existing.id === item.id)) {
    return {
      ...turn,
      items: turn.items.map((existing) => (existing.id === item.id ? item : existing))
    }
  }
  return { ...turn, items: [...turn.items, item] }
}

export function replaceTurnItem(
  turn: TurnEntity,
  itemId: string,
  patch: Partial<TurnItem>
): TurnEntity {
  return {
    ...turn,
    items: turn.items.map((existing) =>
      existing.id === itemId ? ({ ...existing, ...patch } as TurnItem) : existing
    )
  }
}

export function startTurn(turn: TurnEntity, startedAt?: string): TurnEntity {
  return {
    ...turn,
    status: 'running',
    startedAt: startedAt ?? new Date().toISOString()
  }
}

export function finishTurn(
  turn: TurnEntity,
  status: Extract<TurnStatus, 'completed' | 'failed' | 'aborted'>,
  finishedAt?: string
): TurnEntity {
  return {
    ...turn,
    status,
    finishedAt: finishedAt ?? new Date().toISOString(),
    steering: []
  }
}
