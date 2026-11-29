import i18n from '../i18n'
import { redactSecrets, redactSecretText } from '@shared/secret-redaction'

type RuntimeErrorPayload = {
  code?: string
  error?: string | { code?: string; message?: string; status?: number }
  message?: string
  details?: unknown
  severity?: 'info' | 'warning' | 'error'
}

export type RuntimeErrorView = {
  summary: string
  detail?: string
  code?: string
  settingsAction?: 'agents'
}

function readJsonPayload(raw: string): RuntimeErrorPayload | null {
  try {
    return JSON.parse(raw) as RuntimeErrorPayload
  } catch {
    return null
  }
}

function stripIpcPrefix(message: string): string {
  return message
    .replace(/^Error invoking remote method ['"][^'"]+['"]:\s*/i, '')
    .replace(/^Error:\s*/i, '')
    .trim()
}

export function getRuntimeErrorCode(error: unknown): string | null {
  const raw = stripIpcPrefix(error instanceof Error ? error.message : String(error ?? ''))
  const payload = readJsonPayload(raw)
  return runtimeErrorCode(payload, raw)
}

function runtimeErrorCode(payload: RuntimeErrorPayload | null, raw: string): string | null {
  const fromCode = typeof payload?.code === 'string' ? payload.code.trim() : ''
  const message = stripIpcPrefix(payloadMessage(payload) || raw)
  // Older runtimes flattened this known failure into a generic conflict.
  if ((!fromCode || fromCode === 'conflict') && message === 'engineering context changed after approval; refresh context and replan') return 'engineering_plan_stale'
  if ((!fromCode || fromCode === 'conflict') && /^engineering_plan_typed_resume_required(?::|$)/.test(message)) return 'engineering_plan_typed_resume_required'
  if (fromCode) return fromCode.toLowerCase()
  if (payload?.error && typeof payload.error === 'object' && typeof payload.error.code === 'string') return payload.error.code.trim().toLowerCase()
  const fromError = typeof payload?.error === 'string' ? payload.error.trim() : ''
  if (fromError) return fromError.toLowerCase()
  const lowered = stripIpcPrefix(payloadMessage(payload) || raw).toLowerCase()
  if (/^engineering_plan_execution_failed(?::|$)/.test(lowered)) return 'engineering_plan_execution_failed'
  if (/^engineering_plan_steps_incomplete(?::|$)/.test(lowered)) return 'engineering_plan_steps_incomplete'
  if (/^engineering_plan_binding_missing(?::|$)/.test(lowered)) return 'engineering_plan_binding_missing'
  if (message === '授权账号无法核验') return 'connector_identity_unverified'
  if (message.startsWith('下载摘要不匹配')) return 'connector_download_corrupt'
  if (lowered === 'runtime timeout') return 'runtime_timeout'
  if (lowered.startsWith('[skill_unavailable]')) return 'skill_unavailable'
  if (/\bspawn\s+(?:einval|enoent|eacces)\b/i.test(message)) return 'local_tool_start_failed'
  if (lowered.includes('model_provider_unavailable')) return 'model_provider_unavailable'
  if (lowered.includes('fetch failed')) return 'fetch_failed'
  if (lowered.includes('runtime unhealthy')) return 'runtime_unhealthy'
  if (lowered.includes('active turn')) return 'turn_in_progress'
  if (lowered.includes('preload bridge missing')) return 'preload_bridge_missing'
  if (
    lowered.includes('managed runtime npm package missing') ||
    lowered.includes('kun npm package missing') ||
    lowered.includes('cannot find package.json')
  ) {
    return 'runtime_binary_not_installed'
  }
  return null
}

function payloadMessage(payload: RuntimeErrorPayload | null): string {
  if (typeof payload?.message === 'string' && payload.message.trim()) return payload.message.trim()
  if (payload?.error && typeof payload.error === 'object') {
    const message = payload.error.message
    if (typeof message === 'string' && message.trim()) return message.trim()
  }
  return ''
}

function redactHomePaths(value: string): string {
  return value
    .replace(/\/Users\/[^/\s]+/g, '~')
    .replace(/[A-Za-z]:\\Users\\[^\\\s]+/g, '~')
}

function detailString(value: unknown): string {
  if (value === undefined) return ''
  const redacted = redactSecrets(value)
  if (typeof redacted === 'string') return redactHomePaths(redactSecretText(redacted))
  try {
    return redactHomePaths(JSON.stringify(redacted, null, 2))
  } catch {
    return redactHomePaths(String(redacted))
  }
}

export function hasLocalizedRuntimeSummary(code: string | null | undefined, text = ''): boolean {
  return Boolean(localizedRuntimeSummary(code ? code.trim().toLowerCase() : null, text))
}

function localizedRuntimeSummary(code: string | null, text: string): string | null {
  const lowered = text.toLowerCase()
  if (code === 'connector_identity_unverified') return i18n.t('common:connectorIdentityUnverified')
  if (code === 'connector_download_corrupt') return i18n.t('common:connectorDownloadCorrupt')
  if (code === 'runtime_timeout') return i18n.t('common:runtimeTimeoutTryAgain')
  if (code === 'local_tool_start_failed') return i18n.t('common:runtimeLocalToolStartFailed')
  if (code === 'response_interrupted') return i18n.t('common:runtimeResponseInterrupted')
  if (
    code === 'execution_budget_exhausted' ||
    code === 'duration_budget_exhausted' ||
    code === 'turn_total_timeout' ||
    code === 'budget_limited'
  ) {
    return i18n.t('common:taskPresentation_execution_budget')
  }
  if (code === 'outcome_unknown') return i18n.t('common:taskPresentation_outcome_unknown')
  if (code === 'approval_expired') return i18n.t('common:taskPresentation_approval_expired')
  if (code === 'tool_repeated_failure' || code === 'tool_storm_suppressed') {
    return i18n.t('common:taskPresentation_tool_repeated_failure')
  }
  if (
    code === 'execution_grant_expired' ||
    code === 'execution_grant_revoked' ||
    code === 'execution_grant_scope'
  ) {
    return i18n.t('common:capabilityExecutionGrantExpiredSummary')
  }
  if (code === 'external_effect_retry_blocked') {
    return i18n.t('common:runtimeExternalEffectRetryBlocked')
  }
  if (code === 'max_tokens') return i18n.t('common:runtimeMaxTokensReached')
  if (
    code === 'policy_blocked' ||
    code === 'approval_policy_blocked' ||
    code === 'workspace_path_blocked'
  ) {
    return i18n.t('common:runtimePolicyBlocked')
  }
  if (code === 'approval_not_pending' || code === 'stale_request') {
    return i18n.t('common:taskWorkspaceDecisionRefresh')
  }
  if (
    code === 'missing_credentials' ||
    code === 'invalid_credentials' ||
    code === 'insufficient_scope'
  ) {
    return i18n.t('common:runtimeConnectorCredentialsRequired')
  }
  if (code === 'capability_reference_unavailable') return i18n.t('common:composerCapabilitySelectionUnavailable')
  if (code === 'engineering_plan_stale') return i18n.t('common:runtimeEngineeringPlanStale')
  if (code === 'engineering_plan_execution_failed') return i18n.t('common:runtimeEngineeringPlanExecutionFailed')
  if (code === 'engineering_plan_steps_incomplete') return i18n.t('common:runtimeEngineeringPlanStepsIncomplete')
  if (code === 'engineering_plan_binding_missing') return i18n.t('common:runtimeEngineeringPlanBindingMissing')
  if (code === 'engineering_plan_typed_resume_required') return i18n.t('common:runtimeEngineeringPlanTypedResumeRequired')
  if (code === 'model_provider_unavailable' || code === 'provider_unavailable' || lowered.includes('model_provider_unavailable')) {
    return i18n.t('common:runtimeModelProviderUnavailable')
  }

  if (code === 'fetch_failed' || lowered.includes('fetch failed')) {
    return i18n.t('common:runtimeFetchFailed')
  }

  if (code === 'missing_api_key') {
    return i18n.t('common:runtimeMissingApiKey')
  }

  if (code === 'runtime_offline') {
    return i18n.t('common:runtimeAutoStartDisabled')
  }

  if (code === 'runtime_auth_required') {
    return i18n.t('common:runtimeAuthRequired')
  }

  if (code === 'runtime_request_user_input_unsupported') {
    return i18n.t('common:runtimeUserInputUnsupported')
  }

  if (code === 'runtime_port_conflict') {
    return i18n.t('common:runtimePortConflict')
  }

  if (code === 'runtime_unhealthy' || lowered.includes('runtime unhealthy')) {
    return i18n.t('common:runtimeUnhealthy')
  }

  if (code === 'turn_in_progress' || lowered.includes('active turn')) {
    return i18n.t('common:runtimeActiveTurn')
  }

  if (code === 'skill_unavailable') {
    return i18n.t('common:slashSkillUnavailable')
  }

  if (code === 'runtime_binary_not_installed') {
    return i18n.t('common:runtimeBinaryNotInstalled')
  }

  if (code === 'preload_bridge_missing' || lowered.includes('preload bridge missing')) {
    return i18n.t('common:preloadBridgeMissing')
  }

  return null
}

function shouldOpenAgentsSettings(code: string | null): boolean {
  return code === 'model_provider_unavailable' || code === 'missing_api_key' ||
    code === 'runtime_offline' ||
    code === 'runtime_auth_required' ||
    code === 'runtime_port_conflict'
}

export function describeRuntimeError(error: unknown, fallback?: string): RuntimeErrorView {
  const raw = stripIpcPrefix(error instanceof Error ? error.message : String(error ?? ''))
  const payload = readJsonPayload(raw)
  const errorCode = runtimeErrorCode(payload, raw)
  const payloadText = payloadMessage(payload)
  const text = stripIpcPrefix(payloadText || raw)
  const redactedText = redactHomePaths(redactSecretText(text))
  const summary = localizedRuntimeSummary(errorCode, redactedText) ||
    fallback ||
    i18n.t('common:runtimeRequestFailed')
  const details: string[] = []
  if (errorCode) details.push(`Code: ${errorCode}`)
  if (payload?.severity) details.push(`Severity: ${payload.severity}`)
  if (redactedText && redactedText !== summary) {
    details.push(`Message:\n${redactedText}`)
  }
  const payloadDetails = detailString(payload?.details)
  if (payloadDetails) details.push(`Details:\n${payloadDetails}`)
  if (!payload && raw && raw !== redactedText) {
    details.push(`Raw:\n${redactHomePaths(redactSecretText(raw))}`)
  }
  return {
    summary,
    ...(details.length > 0 ? { detail: details.join('\n\n') } : {}),
    ...(errorCode ? { code: errorCode } : {}),
    ...(shouldOpenAgentsSettings(errorCode) ? { settingsAction: 'agents' as const } : {})
  }
}

export function formatRuntimeError(error: unknown, fallback?: string): string {
  return describeRuntimeError(error, fallback).summary
}
