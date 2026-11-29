import { z } from 'zod'

export const ApprovalScopeSchema = z.enum(['once', 'similar', 'session'])
export type ApprovalScope = z.infer<typeof ApprovalScopeSchema>

export const ApprovalDecisionRequest = z.object({
  decision: z.enum(['allow', 'deny']),
  /** Scope of an allow decision: single call, similar commands/tools, or whole session. */
  scope: ApprovalScopeSchema.optional(),
  /** Optional human-readable reason stored alongside the resolution. */
  reason: z.string().optional()
})
export type ApprovalDecisionRequest = z.infer<typeof ApprovalDecisionRequest>

export const ApprovalDecisionResponse = z.object({
  approvalId: z.string().min(1),
  decision: z.enum(['allow', 'deny']),
  scope: ApprovalScopeSchema.optional(),
  status: z.enum(['allowed', 'denied', 'expired'])
})
export type ApprovalDecisionResponse = z.infer<typeof ApprovalDecisionResponse>
