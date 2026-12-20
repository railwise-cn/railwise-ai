import { beforeEach, describe, expect, it } from 'vitest'
import i18n from '../i18n'
import { describeRuntimeError, formatRuntimeError, getRuntimeErrorCode, resolveRuntimeBannerSettingsSection } from './format-runtime-error'

describe('format runtime error', () => {
  it.each(['en', 'zh'])('explains typed engineering resume requirements from a conflict envelope in %s', async language => {
    await i18n.changeLanguage(language)
    const code = 'engineering_plan_typed_resume_required'
    const message = `${code}: continue or replan from the approved engineering plan`
    for (const raw of [message, JSON.stringify({ code: 'conflict', message }), JSON.stringify({ code, message: 'PRIVATE' })]) {
      const error = new Error(`Error invoking remote method 'runtime:request': Error: ${raw}`)
      expect(getRuntimeErrorCode(error)).toBe(code)
      expect(formatRuntimeError(error)).toBe(i18n.t('common:runtimeEngineeringPlanTypedResumeRequired'))
      expect(describeRuntimeError(error).settingsAction).toBeUndefined()
    }
    expect(formatRuntimeError(new Error(JSON.stringify({ code: 'conflict', message: `${code}_extra: PRIVATE` })), 'Fallback')).toBe('Fallback')
    expect(formatRuntimeError(new Error(JSON.stringify({ code: 'conflict', message: `PRIVATE ${message}` })), 'Fallback')).toBe('Fallback')
  })
  it.each(['en', 'zh'])('localizes incomplete plan reasons without exposing internal step identifiers in %s', async language => {
    await i18n.changeLanguage(language)
    for (const [code, key] of [
      ['engineering_plan_execution_failed', 'runtimeEngineeringPlanExecutionFailed'],
      ['engineering_plan_steps_incomplete', 'runtimeEngineeringPlanStepsIncomplete'],
      ['engineering_plan_binding_missing', 'runtimeEngineeringPlanBindingMissing']
    ]) {
      const message = `${code}: PRIVATE step-id`
      expect(formatRuntimeError(new Error(message), 'Fallback')).toBe(i18n.t(`common:${key}`))
      expect(formatRuntimeError(new Error(JSON.stringify({ code, message })), 'Fallback')).toBe(i18n.t(`common:${key}`))
      expect(formatRuntimeError(new Error(`${code}_extra: PRIVATE`), 'Fallback')).toBe('Fallback')
    }
  })
  it.each(['en', 'zh'])('localizes stale engineering approval by exact code and legacy message in %s', async language => {
    await i18n.changeLanguage(language)
    const legacy = 'engineering context changed after approval; refresh context and replan'
    const expected = i18n.t('common:runtimeEngineeringPlanStale')
    for (const message of [
      JSON.stringify({ code: 'engineering_plan_stale', message: 'PRIVATE backend content' }),
      JSON.stringify({ error: { code: 'engineering_plan_stale', message: 'PRIVATE backend content' } }),
      JSON.stringify({ code: 'conflict', message: legacy }),
      legacy
    ]) {
      const error = new Error(`Error invoking remote method 'runtime:request': Error: ${message}`)
      expect(getRuntimeErrorCode(error)).toBe('engineering_plan_stale')
      expect(formatRuntimeError(error, 'Fallback')).toBe(expected)
      expect(formatRuntimeError(error, 'Fallback')).not.toContain('PRIVATE')
      expect(describeRuntimeError(error).settingsAction).toBeUndefined()
    }
    expect(expected).not.toBe('runtimeEngineeringPlanStale')
    expect(formatRuntimeError(new Error(JSON.stringify({ code: 'engineering_plan_stale_extra', message: legacy + ' PRIVATE' })), 'Fallback')).toBe('Fallback')
    expect(formatRuntimeError(new Error('PRIVATE ' + legacy), 'Fallback')).toBe('Fallback')
    expect(formatRuntimeError(new Error(JSON.stringify({ code: 'internal_error', message: 'PRIVATE backend content' })), 'Fallback')).toBe('Fallback')
  })
  it.each(['en', 'zh'])('explains a removed provider with a settings recovery action in %s', async language => {
    await i18n.changeLanguage(language)
    for (const message of ['model_provider_unavailable: saved-provider', JSON.stringify({ code: 'model_provider_unavailable', message: 'saved-provider' })]) {
      expect(describeRuntimeError(new Error(message))).toMatchObject({ code: 'model_provider_unavailable', settingsAction: 'providers', summary: i18n.t('common:runtimeModelProviderUnavailable') })
    }
  })
  beforeEach(async () => {
    await i18n.changeLanguage('en')
  })

  it('uses code fields for localized summaries and settings actions', () => {
    const error = new Error(JSON.stringify({
      code: 'missing_api_key',
      message: 'api-key=sk-test is missing',
      details: { Authorization: 'Bearer runtime-token' }
    }))

    const view = describeRuntimeError(error)

    expect(view.summary).toBe(i18n.t('common:runtimeMissingApiKey'))
    expect(view.code).toBe('missing_api_key')
    expect(view.settingsAction).toBe('providers')
    expect(view.detail).toContain('<redacted>')
    expect(view.detail).not.toContain('sk-test')
    expect(view.detail).not.toContain('runtime-token')
  })

  it('keeps unknown technical failures in redacted details', () => {
    const view = describeRuntimeError(new Error("Error invoking remote method 'connector:start': child process returned exit code 1 password=private"), 'Check the connector and try again.')
    expect(view.summary).toBe('Check the connector and try again.')
    expect(view.detail).toContain('exit code 1')
    expect(view.detail).not.toContain('private')
  })

  it('supports legacy error envelopes and Electron IPC prefixes', () => {
    const error = new Error(
      `Error invoking remote method 'runtime:request': Error: ${JSON.stringify({
        error: 'fetch_failed',
        message: 'fetch failed'
      })}`
    )

    expect(getRuntimeErrorCode(error)).toBe('fetch_failed')
    expect(formatRuntimeError(error)).toBe(i18n.t('common:runtimeFetchFailed'))
  })

  it.each(['en', 'zh'])('localizes task budget, external-effect retry, outcome-unknown, and redacts home paths in %s', async language => {
    await i18n.changeLanguage(language)
    expect(formatRuntimeError(new Error(JSON.stringify({ code: 'execution_budget_exhausted', message: 'Task exhausted budget' }))))
      .toBe(i18n.t('common:taskPresentation_execution_budget'))
    expect(formatRuntimeError(new Error(JSON.stringify({ code: 'external_effect_retry_blocked', message: 'Unverified receipt in /Users/alice/work' }))))
      .toBe(i18n.t('common:runtimeExternalEffectRetryBlocked'))
    const detailed = describeRuntimeError(new Error(JSON.stringify({ code: 'outcome_unknown', message: 'Check /Users/alice/project/out.mp4' })))
    expect(detailed.summary).toBe(i18n.t('common:taskPresentation_outcome_unknown'))
    expect(detailed.detail).toContain('~/project/out.mp4')
    expect(detailed.detail).not.toContain('/Users/alice')
  })

  it.each(['en', 'zh'])('provides actionable summaries and provider routing for upstream model errors in %s', async language => {
    await i18n.changeLanguage(language)
    const providerCases = [
      ['http_401', 'runtimeHttp401'],
      ['http_402', 'runtimeHttp402'],
      ['http_403', 'runtimeHttp403'],
      ['http_404', 'runtimeHttp404']
    ] as const
    for (const [code, key] of providerCases) {
      const view = describeRuntimeError(new Error(JSON.stringify({ code, message: 'upstream error' })))
      expect(view.code).toBe(code)
      expect(view.summary).toBe(i18n.t(`common:${key}`))
      expect(view.settingsAction).toBe('providers')
    }

    const nonRoutingCases = [
      ['rate_limited', 'runtimeRateLimited'],
      ['http_429', 'runtimeRateLimited'],
      ['context_length_exceeded', 'runtimeContextLengthExceeded'],
      ['deepseek_http_5xx', 'runtimeUpstream5xx'],
      ['deepseek_unreachable', 'runtimeProviderUnreachable'],
      ['stream_idle_timeout', 'runtimeStreamIdleTimeout'],
      ['model_modality_unsupported', 'runtimeModelModalityUnsupported']
    ] as const
    for (const [code, key] of nonRoutingCases) {
      const view = describeRuntimeError(new Error(JSON.stringify({ code, message: 'upstream error' })))
      expect(view.code).toBe(code)
      expect(view.summary).toBe(i18n.t(`common:${key}`))
      expect(view.settingsAction).toBeUndefined()
    }

    expect(describeRuntimeError(new Error(JSON.stringify({ code: 'runtime_port_conflict', message: 'port busy' }))).settingsAction).toBe('agents')
    expect(resolveRuntimeBannerSettingsSection('API Key 无效', 'Code: http_401')).toBe('providers')
    expect(resolveRuntimeBannerSettingsSection('Local service offline', 'Code: runtime_offline')).toBe('agents')
  })

  it.each(['en', 'zh'])('classifies raw upstream HTTP status messages (402 insufficient balance, 401, 429, 503) even when code is omitted in %s', async language => {
    await i18n.changeLanguage(language)
    const raw402 = 'model request failed with status 402: {"error":{"message":"Insufficient Balance (request_id: req-1)","type":"insufficient_balance_error","param":null,"code":"insufficient_balance_error"}}'
    const view402 = describeRuntimeError(new Error(raw402))
    expect(view402.code).toBe('http_402')
    expect(view402.summary).toBe(i18n.t('common:runtimeHttp402'))
    expect(view402.settingsAction).toBe('providers')
    expect(resolveRuntimeBannerSettingsSection(view402.summary, view402.detail)).toBe('providers')

    const view401 = describeRuntimeError(new Error('model request failed with status 401: {"error":{"message":"Authentication Fails"}}'))
    expect(view401.code).toBe('http_401')
    expect(view401.summary).toBe(i18n.t('common:runtimeHttp401'))
    expect(view401.settingsAction).toBe('providers')

    const view429 = describeRuntimeError(new Error('model request failed with status 429: too busy'))
    expect(view429.code).toBe('rate_limited')
    expect(view429.summary).toBe(i18n.t('common:runtimeRateLimited'))

    const view503 = describeRuntimeError(new Error('model request failed with status 503: service unavailable'))
    expect(view503.code).toBe('deepseek_http_5xx')
    expect(view503.summary).toBe(i18n.t('common:runtimeUpstream5xx'))
  })
})
