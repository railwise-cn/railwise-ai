import { z } from 'zod'

export const CuaAppGrantDecision = z.enum(['allow_observe', 'allow_act', 'deny'])
export type CuaAppGrantDecision = z.infer<typeof CuaAppGrantDecision>

export const CuaAppGrantSchema = z.object({
  /** Canonical platform app identifier: macOS bundleId or normalized Windows exe path / AUMID. */
  appId: z.string().trim().min(1).max(512),
  displayName: z.string().trim().min(1).max(240),
  executablePath: z.string().trim().min(1).max(1024).optional(),
  decision: CuaAppGrantDecision,
  scope: z.enum(['persistent', 'session']).default('persistent'),
  updatedAt: z.string().min(1)
})
export type CuaAppGrant = z.infer<typeof CuaAppGrantSchema>

export const CuaDriverSourceSchema = z.enum(['managed', 'system'])
export type CuaDriverSource = z.infer<typeof CuaDriverSourceSchema>

export const CuaDriverExecutionModeSchema = z.enum(['observe', 'act'])
export type CuaDriverExecutionMode = z.infer<typeof CuaDriverExecutionModeSchema>

export const CuaDriverDeliveryPreferenceSchema = z.enum(['smart_background', 'background_first', 'foreground'])
export type CuaDriverDeliveryPreference = z.infer<typeof CuaDriverDeliveryPreferenceSchema>

export const CuaDriverStateSchema = z.enum([
  'not_installed',
  'needs_permissions',
  'ready',
  'disabled',
  'error',
  'unsupported'
])
export type CuaDriverState = z.infer<typeof CuaDriverStateSchema>

export const CuaDriverCapabilityConfig = z.object({
  enabled: z.boolean().default(false),
  userDisabled: z.boolean().default(false),
  source: CuaDriverSourceSchema.default('managed'),
  executablePath: z.string().min(1).optional(),
  executableHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  version: z.string().min(1).optional(),
  executionMode: CuaDriverExecutionModeSchema.default('observe'),
  deliveryPreference: CuaDriverDeliveryPreferenceSchema.default('foreground'),
  deliveryPreferenceExplicit: z.boolean().optional(),
  showVisualOverlay: z.boolean().default(true),
  showLivePreview: z.boolean().default(true),
  blockedAppIds: z.array(z.string().trim().min(1).max(512)).max(128).default([]),
  appGrants: z.array(CuaAppGrantSchema).max(256).default([]),
  state: CuaDriverStateSchema.default('not_installed'),
  revision: z.number().int().nonnegative().default(0),
  checkedAt: z.string().optional(),
  code: z.string().optional(),
  message: z.string().optional()
})
export type CuaDriverCapabilityConfig = z.infer<typeof CuaDriverCapabilityConfig>

export const CuaWindowBoundsSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().nonnegative(),
  height: z.number().finite().nonnegative()
})
export type CuaWindowBounds = z.infer<typeof CuaWindowBoundsSchema>

export const CuaActionPointSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite()
})
export type CuaActionPoint = z.infer<typeof CuaActionPointSchema>

export const CuaActionWaypointSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  label: z.string().max(80).optional()
})
export type CuaActionWaypoint = z.infer<typeof CuaActionWaypointSchema>

export const CuaImageSizeSchema = z.object({
  width: z.number().finite().positive(),
  height: z.number().finite().positive()
})
export type CuaImageSize = z.infer<typeof CuaImageSizeSchema>

export const CuaActivitySnapshotSchema = z.object({
  sessionId: z.string().min(1),
  threadId: z.string().min(1),
  turnId: z.string().min(1).optional(),
  phase: z.enum(['observing', 'acting', 'idle', 'setup_needed']),
  appName: z.string().max(240).optional(),
  appId: z.string().max(512).optional(),
  executablePath: z.string().max(1024).optional(),
  pid: z.number().int().positive().optional(),
  windowId: z.string().max(64).optional(),
  windowTitle: z.string().max(320).optional(),
  windowBounds: CuaWindowBoundsSchema.optional(),
  deliveryMode: z.enum(['background', 'foreground']).optional(),
  actionKind: z.string().max(80).optional(),
  actionSummary: z.string().max(320).optional(),
  actionPoint: CuaActionPointSchema.optional(),
  actionWaypoints: z.array(CuaActionWaypointSchema).max(64).optional(),
  imageSize: CuaImageSizeSchema.optional(),
  previewImagePath: z.string().max(1024).optional(),
  updatedAt: z.string().min(1)
})
export type CuaActivitySnapshot = z.infer<typeof CuaActivitySnapshotSchema>

export const CuaExecutionScopeSchema = z.object({
  executionMode: CuaDriverExecutionModeSchema.default('observe'),
  deliveryPreference: CuaDriverDeliveryPreferenceSchema.default('foreground'),
  allowedAppIds: z.array(z.string().min(1)).optional(),
  revision: z.number().int().nonnegative().default(0)
})
export type CuaExecutionScope = z.infer<typeof CuaExecutionScopeSchema>

/** Non-overridable self-targeting identifiers (prevents self-approval clickjacking). */
export const RAILWISE_SELF_BUNDLE_IDS = [
  'com.wangjiawei508.workgpt'
] as const

export const RAILWISE_SELF_BUNDLE_PREFIXES = [
  'com.wangjiawei508.workwise.'
] as const

export const RAILWISE_SELF_APP_NAMES = [
  'railwise ai',
  'workwise'
] as const

/** Default high-sensitivity credential/security apps blocked from automated CUA control. */
export const DEFAULT_CUA_SENSITIVE_APP_PATTERNS: readonly RegExp[] = [
  /^com\.apple\.keychainaccess$/i,
  /^com\.apple\.securityagent$/i,
  /^com\.apple\.passwords$/i,
  /^com\.1password\./i,
  /^com\.agilebits\.onepassword/i,
  /^com\.bitwarden\./i,
  /^org\.keepassxc\./i,
  /^com\.dashlane\./i,
  /^com\.lastpass\./i,
  /\bkeychain\s*access\b/i,
  /\b1password\b/i,
  /\bbitwarden\b/i,
  /\bkeepass(?:xc)?\b/i,
  /\bcredentialuibroker(?:\.exe)?\b/i,
  /\bconsent(?:\.exe)?\b/i,
  /\blockapp(?:\.exe)?\b/i,
  /\bwindowssecurityhealthsystray(?:\.exe)?\b/i,
  /\bsecurityagent\b/i
]

export function normalizeCuaAppId(value: string | undefined): string {
  return value?.trim().toLowerCase() ?? ''
}

export function isRailWiseSelfTarget(input: {
  pid?: number
  appId?: string
  appName?: string
  executablePath?: string
  selfPids?: ReadonlySet<number>
}): boolean {
  if (input.pid !== undefined && input.selfPids?.has(input.pid)) return true
  const normalizedId = normalizeCuaAppId(input.appId)
  if (normalizedId) {
    if (RAILWISE_SELF_BUNDLE_IDS.some((id) => normalizedId === id)) return true
    if (RAILWISE_SELF_BUNDLE_PREFIXES.some((prefix) => normalizedId.startsWith(prefix))) return true
  }
  const normalizedName = normalizeCuaAppId(input.appName)
  if (normalizedName && RAILWISE_SELF_APP_NAMES.some((name) => normalizedName === name || normalizedName.startsWith(`${name} `))) {
    return true
  }
  const normalizedPath = normalizeCuaAppId(input.executablePath)
  if (normalizedPath && (normalizedPath.includes('/railwise ai.app/') || normalizedPath.endsWith('/railwise ai.exe') || normalizedPath.endsWith('\\railwise ai.exe'))) {
    return true
  }
  return false
}

export function isSensitiveOrBlockedTarget(input: {
  appId?: string
  appName?: string
  executablePath?: string
  blockedAppIds?: readonly string[]
}): { blocked: boolean; reason?: string } {
  const candidates = [
    normalizeCuaAppId(input.appId),
    normalizeCuaAppId(input.appName),
    normalizeCuaAppId(input.executablePath)
  ].filter(Boolean)

  for (const candidate of candidates) {
    if (DEFAULT_CUA_SENSITIVE_APP_PATTERNS.some((pattern) => pattern.test(candidate))) {
      return { blocked: true, reason: 'sensitive_credential_app' }
    }
  }
  const customBlocked = (input.blockedAppIds ?? []).map(normalizeCuaAppId).filter(Boolean)
  for (const blocked of customBlocked) {
    if (candidates.some((candidate) => candidate === blocked || candidate.includes(blocked))) {
      return { blocked: true, reason: 'user_blocked_app' }
    }
  }
  return { blocked: false }
}

/** Marker prefix embedded in CUA approval summaries so the renderer can display native app icons and persistent-grant actions. */
export const CUA_APPROVAL_META_PREFIX = '[CUA_APPROVAL_META]'

export type CuaApprovalMetadata = {
  appId: string
  displayName: string
  executablePath?: string
  access: 'observe' | 'act'
  actionKind: string
  deliveryMode: 'background' | 'foreground'
  windowTitle?: string
}

export function formatCuaApprovalSummary(meta: CuaApprovalMetadata, readableText: string): string {
  return `${readableText}\n${CUA_APPROVAL_META_PREFIX}${JSON.stringify(meta)}`
}

export function parseCuaApprovalSummary(summary: string): { text: string; meta?: CuaApprovalMetadata } {
  const idx = summary.indexOf(CUA_APPROVAL_META_PREFIX)
  if (idx < 0) return { text: summary }
  const text = summary.slice(0, idx).trim()
  const rawJson = summary.slice(idx + CUA_APPROVAL_META_PREFIX.length).trim()
  try {
    const parsed = JSON.parse(rawJson) as CuaApprovalMetadata
    if (parsed && typeof parsed.appId === 'string' && typeof parsed.displayName === 'string') {
      return { text, meta: parsed }
    }
  } catch { /* fall through */ }
  return { text }
}

const CUA_EXPLANATORY_RE = /^(?:如何|怎么|怎样|什么是|介绍|解释|how\s+to\b|what\s+is\b)/i
const CUA_NEGATED_CLAUSE_RE = /(?:不要|不用|不使用|别用|无需|禁止|\bdo\s+not\s+use\b|\bdon['’]t\s+use\b|\bwithout\b)\s*(?:使用|用|通过)?\s*(?:\bcua\b|电脑操控|桌面操控|computer\s*use)/gi
const CUA_EXPLICIT_INTENT_RE = /(?:\bcua\b|电脑操控|桌面操控|computer\s*use)/i

/**
 * Returns true when the user's prompt positively asks to perform an action via
 * Computer Use (`cua` / 电脑操控 / 桌面操控), excluding explanatory questions
 * and negated clauses ("不用 cua").
 */
export function isExplicitCuaRequest(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed || CUA_EXPLANATORY_RE.test(trimmed)) return false
  const positive = trimmed.replace(CUA_NEGATED_CLAUSE_RE, ' ')
  return CUA_EXPLICIT_INTENT_RE.test(positive)
}
