import { z } from 'zod'
import { ReviewOutputSchema, ReviewTargetSchema } from './review.js'
import { RuntimeErrorSeverity } from './errors.js'
import { WorkspaceReferenceSchema } from './workspace-references.js'
import { CallableCapabilityReferencesSchema, SkillSelectionsSchema } from './callable-capabilities.js'
import { DshUiBlock } from './dsh-ui.js'
import { UiActionAudit } from './ui-actions.js'
import { CapabilityPreflightSchema } from './harness.js'

/**
 * Conversation items returned as part of a thread or turn.
 *
 * Items represent normalized content (text, reasoning, tool calls, tool
 * results, approvals, and errors). The renderer maps items into chat
 * blocks; the server only persists and replays them.
 */
export const TurnItemRole = z.enum(['user', 'assistant', 'system', 'tool'])
export type TurnItemRole = z.infer<typeof TurnItemRole>

export const TurnItemStatus = z.enum([
  'pending',
  'running',
  'completed',
  'failed',
  'aborted'
])
export type TurnItemStatus = z.infer<typeof TurnItemStatus>

export const TurnItemBase = z.object({
  id: z.string().min(1),
  turnId: z.string().min(1),
  threadId: z.string().min(1),
  role: TurnItemRole,
  status: TurnItemStatus,
  /** Local coordination history; its grouping ID is not an execution Turn. */
  conversationReceiptId: z.string().min(1).optional(),
  taskInputId: z.string().min(1).optional(),
  sourceRequestId: z.string().min(1).optional(),
  createdAt: z.string(),
  finishedAt: z.string().optional()
})

const UserInputOptionSchema = z.object({
  label: z.string().min(1),
  description: z.string()
})

const UserInputQuestionSchema = z.object({
  header: z.string().min(1),
  id: z.string().min(1),
  question: z.string().min(1),
  options: z.array(UserInputOptionSchema)
})

export const UserTurnItem = TurnItemBase.extend({
  kind: z.literal('user_message'),
  text: z.string(),
  displayText: z.string().optional(),
  attachmentIds: z.array(z.string().min(1)).optional(),
  workspaceReferences: z.array(WorkspaceReferenceSchema).max(32).optional(),
  capabilityReferences: CallableCapabilityReferencesSchema.optional(),
  skillSelections: SkillSelectionsSchema.optional(),
  activeSkillIds: z.array(z.string().min(1)).max(8).optional()
})
export type UserTurnItem = z.infer<typeof UserTurnItem>

export const TaskIntentCardSchema = z.object({
  threadId: z.string(), taskId: z.string().optional(), attentionId: z.string(),
  request: z.object({ prompt: z.string() }).catchall(z.unknown()),
  choices: z.array(z.enum(['supplement', 'new'])).min(1).max(2)
})
export type TaskIntentCard = z.infer<typeof TaskIntentCardSchema>

export const AssistantTextTurnItem = TurnItemBase.extend({
  kind: z.literal('assistant_text'),
  text: z.string(),
  capabilityCard: z.object({ threadId: z.string(), taskId: z.string(), attentionId: z.string().optional(), prompt: z.string(), capability: CapabilityPreflightSchema }).optional(),
  intentCard: TaskIntentCardSchema.optional(),
  uiBlocks: z.array(DshUiBlock).max(20).optional()
})
export type AssistantTextTurnItem = z.infer<typeof AssistantTextTurnItem>

export const UiActionTurnItem = TurnItemBase.extend({
  kind: z.literal('ui_action'),
  role: z.literal('user'),
  status: z.literal('completed'),
  messageId: UiActionAudit.shape.messageId,
  blockId: UiActionAudit.shape.blockId,
  actionId: UiActionAudit.shape.actionId,
  specFingerprint: UiActionAudit.shape.specFingerprint,
  nodeId: UiActionAudit.shape.nodeId,
  nodeType: UiActionAudit.shape.nodeType,
  fieldName: UiActionAudit.shape.fieldName,
  value: UiActionAudit.shape.value
})
export type UiActionTurnItem = z.infer<typeof UiActionTurnItem>

export const AssistantReasoningTurnItem = TurnItemBase.extend({
  kind: z.literal('assistant_reasoning'),
  text: z.string()
})
export type AssistantReasoningTurnItem = z.infer<typeof AssistantReasoningTurnItem>

export const MAX_TOOL_ARGUMENT_SUMMARY_LENGTH = 1_000

export const ToolCallTurnItem = TurnItemBase.extend({
  kind: z.literal('tool_call'),
  toolName: z.string().min(1),
  callId: z.string().min(1),
  toolKind: z.enum(['tool_call', 'command_execution', 'file_change']),
  arguments: z.record(z.string(), z.unknown()),
  argumentSummary: z.string().max(MAX_TOOL_ARGUMENT_SUMMARY_LENGTH).optional(),
  summary: z.string().optional()
})
export type ToolCallTurnItem = z.infer<typeof ToolCallTurnItem>

export const ToolResultImageRefSchema = z.object({
  path: z.string().min(1),
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  bytes: z.number().int().positive(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  label: z.string().max(240).optional()
})
export type ToolResultImageRef = z.infer<typeof ToolResultImageRefSchema>

export const ToolResultTurnItem = TurnItemBase.extend({
  kind: z.literal('tool_result'),
  toolName: z.string().min(1),
  callId: z.string().min(1),
  toolKind: z.enum(['tool_call', 'command_execution', 'file_change']),
  output: z.unknown(),
  images: z.array(ToolResultImageRefSchema).max(8).optional(),
  isError: z.boolean().default(false)
})
export type ToolResultTurnItem = z.infer<typeof ToolResultTurnItem>

export const ApprovalTurnItem = TurnItemBase.extend({
  kind: z.literal('approval'),
  approvalId: z.string().min(1),
  requestHash: z.string().min(1).max(128).optional(),
  toolName: z.string().min(1),
  summary: z.string(),
  status: z.enum(['pending', 'allowed', 'denied', 'expired'])
})
export type ApprovalTurnItem = z.infer<typeof ApprovalTurnItem>

export const UserInputTurnItem = TurnItemBase.extend({
  kind: z.literal('user_input'),
  inputId: z.string().min(1),
  prompt: z.string(),
  questions: z.array(UserInputQuestionSchema).default([]),
  status: z.enum(['pending', 'submitted', 'cancelled'])
})
export type UserInputTurnItem = z.infer<typeof UserInputTurnItem>

export const CompactionTurnItem = TurnItemBase.extend({
  kind: z.literal('compaction'),
  summary: z.string(),
  replacedTokens: z.number().int().nonnegative(),
  pinnedConstraints: z.array(z.string()),
  sourceDigest: z.string().min(1).optional(),
  digestMarker: z.string().min(1).optional(),
  sourceItemIds: z.array(z.string().min(1)).optional(),
  preservedTailItemIds: z.array(z.string().min(1)).optional()
})
export type CompactionTurnItem = z.infer<typeof CompactionTurnItem>

export const ReviewTurnItem = TurnItemBase.extend({
  kind: z.literal('review'),
  target: ReviewTargetSchema,
  title: z.string().min(1),
  reviewText: z.string().optional(),
  output: ReviewOutputSchema.optional()
})
export type ReviewTurnItem = z.infer<typeof ReviewTurnItem>

export const ErrorTurnItem = TurnItemBase.extend({
  kind: z.literal('error'),
  message: z.string(),
  code: z.string().optional(),
  details: z.unknown().optional(),
  severity: RuntimeErrorSeverity.optional()
})
export type ErrorTurnItem = z.infer<typeof ErrorTurnItem>

export { isConversationReceiptItem } from './conversation-receipt.js'

export const TurnItem = z.discriminatedUnion('kind', [
  UserTurnItem,
  AssistantTextTurnItem,
  UiActionTurnItem,
  AssistantReasoningTurnItem,
  ToolCallTurnItem,
  ToolResultTurnItem,
  ApprovalTurnItem,
  UserInputTurnItem,
  CompactionTurnItem,
  ReviewTurnItem,
  ErrorTurnItem
])
export type TurnItem = z.infer<typeof TurnItem>

export type TurnItemKind = TurnItem['kind']
