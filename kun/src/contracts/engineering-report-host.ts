import { z } from 'zod'

export const MANDATORY_AI_ENGINEERING_DISCLAIMER_ZH =
  'AI 工程辅助分析与复核结论仅供参考，不替代注册岩土/测绘工程师专业判断及法定签章验收。'

export const GuardrailViolationKindV1 = z.enum([
  'UNGROUNDED_NUMBER',
  'FORBIDDEN_COMPLIANCE_WORD',
  'LAZY_VAGUE_PHRASE',
  'UNVERIFIED_CITATION'
])
export type GuardrailViolationKindV1 = z.infer<typeof GuardrailViolationKindV1>

export const GuardrailSeverityV1 = z.enum(['blocking', 'warning'])
export type GuardrailSeverityV1 = z.infer<typeof GuardrailSeverityV1>

export const GuardrailViolationV1 = z.object({
  id: z.string().min(1),
  kind: GuardrailViolationKindV1,
  severity: GuardrailSeverityV1,
  matchedText: z.string().min(1),
  message: z.string().min(1),
  suggestion: z.string().optional(),
  sectionHeading: z.string().optional(),
  lineNumber: z.number().int().positive().optional(),
  fieldKey: z.string().optional(),
  unit: z.string().optional(),
  expectedValue: z.number().optional(),
  actualValue: z.number().optional(),
  standardCode: z.string().optional(),
  replacementCode: z.string().optional()
}).strict()
export type GuardrailViolationV1 = z.infer<typeof GuardrailViolationV1>

export const GuardrailReportV1 = z.object({
  schemaVersion: z.literal(1),
  passed: z.boolean(),
  blockingCount: z.number().int().nonnegative(),
  warningCount: z.number().int().nonnegative(),
  violations: z.array(GuardrailViolationV1),
  checkedAt: z.string().min(1)
}).strict()
export type GuardrailReportV1 = z.infer<typeof GuardrailReportV1>

export const ReportHostStatusV1 = z.enum([
  'draft',
  'guarded',
  'conflict_pending',
  'review_pending',
  'reviewed',
  'finalized'
])
export type ReportHostStatusV1 = z.infer<typeof ReportHostStatusV1>

export const ReportFieldSourceKindV1 = z.enum([
  'computation',
  'dataset',
  'standard',
  'user'
])
export type ReportFieldSourceKindV1 = z.infer<typeof ReportFieldSourceKindV1>

export const ReportFieldProvenanceV1 = z.object({
  fieldKey: z.string().trim().min(1).max(128),
  label: z.string().trim().min(1).max(200),
  unit: z.string().trim().max(32).optional(),
  computedValue: z.number().finite(),
  toleranceAbs: z.number().nonnegative().optional(),
  sourceKind: ReportFieldSourceKindV1,
  sourceRef: z.string().trim().min(1).max(500),
  standardCode: z.string().trim().max(80).optional(),
  aliases: z.array(z.string().trim().min(1).max(80)).max(16).optional(),
  updatedAt: z.string().min(1).optional()
}).strict()
export type ReportFieldProvenanceV1 = z.infer<typeof ReportFieldProvenanceV1>

export const ReportConflictStatusV1 = z.enum([
  'open',
  'resolved_computed',
  'resolved_drafted'
])
export type ReportConflictStatusV1 = z.infer<typeof ReportConflictStatusV1>

export const ReportConflictRecordV1 = z.object({
  id: z.string().min(1),
  fieldKey: z.string().min(1),
  label: z.string().min(1),
  unit: z.string().optional(),
  computedValue: z.number().finite(),
  computedSourceRef: z.string().min(1),
  draftedValue: z.number().finite(),
  draftedMatchedText: z.string().min(1),
  draftedExcerpt: z.string().min(1),
  lineNumber: z.number().int().positive().optional(),
  status: ReportConflictStatusV1,
  resolvedBy: z.string().optional(),
  resolutionNote: z.string().optional(),
  resolvedAt: z.string().optional()
}).strict()
export type ReportConflictRecordV1 = z.infer<typeof ReportConflictRecordV1>

export const ReportReviewVerdictV1 = z.enum([
  'approved_with_disclaimer',
  'changes_requested',
  'blocked'
])
export type ReportReviewVerdictV1 = z.infer<typeof ReportReviewVerdictV1>

export const ReportReviewFindingV1 = z.object({
  id: z.string().min(1),
  severity: z.enum(['critical', 'major', 'minor', 'info']),
  category: z.enum(['numerical', 'compliance', 'citation', 'completeness', 'engineering_logic']),
  title: z.string().min(1),
  detail: z.string().min(1),
  suggestion: z.string().optional(),
  lineNumber: z.number().int().positive().optional()
}).strict()
export type ReportReviewFindingV1 = z.infer<typeof ReportReviewFindingV1>

export const ReportReviewSummaryV1 = z.object({
  reviewId: z.string().min(1),
  reviewerMode: z.enum(['isolated_ai', 'deterministic_audit', 'human']),
  isolatedContextVerified: z.boolean(),
  verdict: ReportReviewVerdictV1,
  summary: z.string().min(1),
  disclaimer: z.string().min(1),
  findings: z.array(ReportReviewFindingV1),
  reviewedAt: z.string().min(1)
}).strict()
export type ReportReviewSummaryV1 = z.infer<typeof ReportReviewSummaryV1>

export const ReportHistoryEntryV1 = z.object({
  revision: z.number().int().positive(),
  action: z.string().min(1),
  status: ReportHostStatusV1,
  actor: z.string().min(1),
  note: z.string().optional(),
  timestamp: z.string().min(1)
}).strict()
export type ReportHistoryEntryV1 = z.infer<typeof ReportHistoryEntryV1>

export const EngineeringReportStateV1 = z.object({
  schemaVersion: z.literal(1),
  reportId: z.string().min(1),
  projectId: z.string().min(1),
  title: z.string().min(1),
  revision: z.number().int().positive(),
  status: ReportHostStatusV1,
  groundedFields: z.array(ReportFieldProvenanceV1),
  allowedStandardCodes: z.array(z.string().trim().min(1).max(80)).default([]),
  narrativeMarkdown: z.string(),
  lastGuardrailReport: GuardrailReportV1.nullable(),
  conflicts: z.array(ReportConflictRecordV1),
  reviewSummary: ReportReviewSummaryV1.nullable().default(null),
  disclaimerText: z.string().min(1),
  history: z.array(ReportHistoryEntryV1),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1)
}).strict()
export type EngineeringReportStateV1 = z.infer<typeof EngineeringReportStateV1>

export const CreateEngineeringReportRequestV1 = z.object({
  reportId: z.string().trim().min(1).max(128).optional(),
  projectId: z.string().trim().min(1).max(128),
  title: z.string().trim().min(1).max(240),
  groundedFields: z.array(ReportFieldProvenanceV1).max(500).default([]),
  allowedStandardCodes: z.array(z.string().trim().min(1).max(80)).max(200).optional(),
  narrativeMarkdown: z.string().max(400_000).optional(),
  actor: z.string().trim().min(1).max(120).optional()
}).strict()
export type CreateEngineeringReportRequestV1 = z.infer<typeof CreateEngineeringReportRequestV1>

export const SubmitNarrativeRequestV1 = z.object({
  expectedRevision: z.number().int().positive(),
  narrativeMarkdown: z.string().min(1).max(400_000),
  actor: z.string().trim().min(1).max(120).optional(),
  requestReview: z.boolean().optional(),
  checkPublicKb: z.boolean().optional()
}).strict()
export type SubmitNarrativeRequestV1 = z.infer<typeof SubmitNarrativeRequestV1>

export const ResolveReportConflictRequestV1 = z.object({
  expectedRevision: z.number().int().positive(),
  conflictId: z.string().trim().min(1).max(128),
  choice: z.enum(['computed', 'drafted']),
  resolutionNote: z.string().trim().max(1_000).optional(),
  applyToNarrative: z.boolean().optional(),
  actor: z.string().trim().min(1).max(120).optional()
}).strict()
export type ResolveReportConflictRequestV1 = z.infer<typeof ResolveReportConflictRequestV1>
