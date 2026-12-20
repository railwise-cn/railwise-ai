import i18n from '../i18n'
import { redactSecrets, redactSecretText } from '@shared/secret-redaction'

type RuntimeErrorPayload = {
  code?: string
  error?: string | { code?: string; message?: string; status?: number }
  message?: string
  details?: unknown
  severity?: 'info' | 'warning' | 'error'
}

export type RuntimeErrorSettingsAction = 'agents' | 'providers'

export type RuntimeErrorView = {
  summary: string
  detail?: string
  code?: string
  settingsAction?: RuntimeErrorSettingsAction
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
  if (payload?.error && typeof payload.error === 'object') {
    if (typeof payload.error.code === 'string' && payload.error.code.trim()) {
      return payload.error.code.trim().toLowerCase()
    }
    if (typeof payload.error.status === 'number') {
      if (payload.error.status === 401) return 'http_401'
      if (payload.error.status === 402) return 'http_402'
      if (payload.error.status === 403) return 'http_403'
      if (payload.error.status === 404) return 'http_404'
      if (payload.error.status === 429) return 'http_429'
      if (payload.error.status >= 500 && payload.error.status < 600) return 'deepseek_http_5xx'
    }
  }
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
  if (lowered.includes('model_modality_unsupported')) return 'model_modality_unsupported'
  if (lowered.includes('stream_idle_timeout')) return 'stream_idle_timeout'
  if (lowered.includes('deepseek_unreachable')) return 'deepseek_unreachable'
  if (lowered.includes('deepseek_http_5xx')) return 'deepseek_http_5xx'
  if (
    lowered.includes('context_length_exceeded') ||
    lowered.includes('maximum context length') ||
    lowered.includes('context window exceeded')
  ) {
    return 'context_length_exceeded'
  }
  if (
    lowered.includes('rate_limited') ||
    lowered.includes('rate limit exceeded') ||
    lowered.includes('too many requests') ||
    /\b(?:http|status)[_\s:-]?429\b/.test(lowered)
  ) {
    return 'rate_limited'
  }
  if (
    lowered.includes('insufficient_balance') ||
    lowered.includes('insufficient balance') ||
    lowered.includes('insufficient_quota') ||
    lowered.includes('payment_required') ||
    /\b(?:http|status)[_\s:-]?402\b/.test(lowered)
  ) {
    return 'http_402'
  }
  if (
    lowered.includes('invalid_api_key') ||
    lowered.includes('invalid api key') ||
    lowered.includes('authentication fails') ||
    /\b(?:http|status)[_\s:-]?401\b/.test(lowered)
  ) {
    return 'http_401'
  }
  if (/\b(?:http|status)[_\s:-]?403\b/.test(lowered)) return 'http_403'
  if (/\b(?:http|status)[_\s:-]?404\b/.test(lowered)) return 'http_404'
  if (/\b(?:http|status)[_\s:-]?50[0234]\b/.test(lowered)) return 'deepseek_http_5xx'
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

  if (code === 'http_401' || code === 'unauthorized' || code === 'invalid_api_key') {
    return i18n.t('common:runtimeHttp401')
  }

  if (
    code === 'http_402' ||
    code === 'insufficient_balance' ||
    code === 'insufficient_balance_error' ||
    code === 'insufficient_quota' ||
    code === 'payment_required'
  ) {
    return i18n.t('common:runtimeHttp402')
  }

  if (code === 'http_403' || code === 'forbidden') {
    return i18n.t('common:runtimeHttp403')
  }

  if (code === 'http_404') {
    return i18n.t('common:runtimeHttp404')
  }

  if (code === 'rate_limited' || code === 'http_429') {
    return i18n.t('common:runtimeRateLimited')
  }

  if (code === 'context_length_exceeded') {
    return i18n.t('common:runtimeContextLengthExceeded')
  }

  if (
    code === 'deepseek_http_5xx' ||
    code === 'upstream_http_5xx' ||
    code === 'http_500' ||
    code === 'http_502' ||
    code === 'http_503' ||
    code === 'http_504'
  ) {
    return i18n.t('common:runtimeUpstream5xx')
  }

  if (code === 'deepseek_unreachable' || code === 'provider_unreachable') {
    return i18n.t('common:runtimeProviderUnreachable')
  }

  if (code === 'stream_idle_timeout') {
    return i18n.t('common:runtimeStreamIdleTimeout')
  }

  if (code === 'model_modality_unsupported') {
    return i18n.t('common:runtimeModelModalityUnsupported')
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

export function settingsSectionForRuntimeErrorCode(
  code: string | null | undefined
): RuntimeErrorSettingsAction | undefined {
  const normalized = code?.trim().toLowerCase() ?? ''
  if (!normalized) return undefined
  if (
    normalized === 'missing_api_key' ||
    normalized === 'http_401' ||
    normalized === 'unauthorized' ||
    normalized === 'invalid_api_key' ||
    normalized === 'http_402' ||
    normalized === 'insufficient_balance' ||
    normalized === 'insufficient_balance_error' ||
    normalized === 'insufficient_quota' ||
    normalized === 'payment_required' ||
    normalized === 'http_403' ||
    normalized === 'forbidden' ||
    normalized === 'http_404' ||
    normalized === 'model_provider_unavailable' ||
    normalized === 'provider_unavailable'
  ) {
    return 'providers'
  }
  if (
    normalized === 'runtime_offline' ||
    normalized === 'runtime_auth_required' ||
    normalized === 'runtime_port_conflict'
  ) {
    return 'agents'
  }
  return undefined
}

export function resolveRuntimeBannerSettingsSection(
  message: string | null | undefined,
  detail?: string | null
): RuntimeErrorSettingsAction {
  const codeMatch = detail?.match(/^\s*Code:\s*([a-z0-9_-]+)/im)
  const fromDetailCode = settingsSectionForRuntimeErrorCode(codeMatch?.[1])
  if (fromDetailCode) return fromDetailCode
  const combined = `${message ?? ''}\n${detail ?? ''}`.toLowerCase()
  if (
    combined.includes('api key') ||
    combined.includes('密钥') ||
    combined.includes('供应商') ||
    combined.includes('provider') ||
    combined.includes('余额不足') ||
    combined.includes('insufficient balance') ||
    combined.includes('insufficient_balance') ||
    combined.includes('insufficient_quota') ||
    combined.includes('missing_api_key') ||
    combined.includes('invalid_api_key') ||
    combined.includes('http_401') ||
    combined.includes('http_402') ||
    combined.includes('http_403') ||
    combined.includes('http_404') ||
    /\b(?:http|status)[_\s:-]?40[1234]\b/.test(combined)
  ) {
    return 'providers'
  }
  return 'agents'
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
  const settingsAction = settingsSectionForRuntimeErrorCode(errorCode)
  return {
    summary,
    ...(details.length > 0 ? { detail: details.join('\n\n') } : {}),
    ...(errorCode ? { code: errorCode } : {}),
    ...(settingsAction ? { settingsAction } : {})
  }
}

export function formatRuntimeError(error: unknown, fallback?: string): string {
  return describeRuntimeError(error, fallback).summary
}
