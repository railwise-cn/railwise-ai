import type {
  ModelProviderConnectionTestPayload,
  ModelProviderConnectionTestResult
} from '../../shared/workwise-api'
import { isLocalBaseUrl, upstreamOpenAiModelsUrl } from '../../shared/openai-compat-url'

const DEFAULT_TIMEOUT_MS = 8_000
const MIN_TIMEOUT_MS = 500
const MAX_TIMEOUT_MS = 30_000
const MAX_DISCOVERED_MODELS = 40
const MAX_REDIRECTS = 2
const ANTHROPIC_API_VERSION = '2023-06-01'

type SafeUrlValidation =
  | { ok: true; url: URL }
  | { ok: false; message: string }

function normalizeHost(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
}

/**
 * Block cloud metadata and link-local addresses to prevent SSRF while
 * explicitly permitting loopback addresses (localhost / 127.0.0.1 / ::1)
 * for local inference servers such as Ollama or LM Studio.
 */
export function isBlockedConnectionTestHost(hostname: string): boolean {
  const host = normalizeHost(hostname)
  if (!host) return true
  if (
    host === '0.0.0.0' ||
    host === '::' ||
    host === '169.254.169.254' ||
    host === '100.100.100.200' ||
    host === 'metadata.google.internal' ||
    host === 'metadata.goog' ||
    host === 'metadata' ||
    host === 'fd00:ec2::254'
  ) {
    return true
  }
  if (host.startsWith('169.254.') || host.startsWith('0.')) return true
  if (host.startsWith('fe80:') || host.startsWith('fe80%')) return true
  // IPv4-mapped IPv6 forms normalized by Node's URL parser (e.g. ::ffff:a9fe:a9fe).
  if (
    host.startsWith('::ffff:169.254.') ||
    host.startsWith('::ffff:a9fe:') ||
    host === '::ffff:100.100.100.200' ||
    host === '::ffff:6464:64c8' ||
    host === '::ffff:0.0.0.0' ||
    host === '::ffff:0:0'
  ) {
    return true
  }
  return false
}

function validateSafeHttpUrl(rawUrl: string): SafeUrlValidation {
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    return { ok: false, message: 'Base URL is required.' }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, message: 'Invalid Base URL format. Use an http:// or https:// URL.' }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, message: `Unsupported URL protocol: ${parsed.protocol}` }
  }
  if (parsed.username || parsed.password) {
    return { ok: false, message: 'Base URL must not embed credentials.' }
  }
  if (isBlockedConnectionTestHost(parsed.hostname)) {
    return { ok: false, message: `Refused to probe blocked or metadata host: ${parsed.hostname}` }
  }
  return { ok: true, url: parsed }
}

function stripTrailingKnownEndpointPath(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '')
  const lower = trimmed.toLowerCase()
  const suffixes = [
    '/chat/completions',
    '/responses',
    '/messages',
    '/images/generations',
    '/images/edits',
    '/image_generation',
    '/models'
  ]
  for (const suffix of suffixes) {
    if (lower.endsWith(suffix)) {
      return trimmed.slice(0, -suffix.length).replace(/\/+$/, '')
    }
  }
  return trimmed
}

function buildAnthropicModelsUrl(baseUrl: string): string {
  const stripped = stripTrailingKnownEndpointPath(baseUrl)
  const segment = stripped.split('/').pop() ?? ''
  if (/^v\d+$/i.test(segment)) {
    return `${stripped}/models`
  }
  return `${stripped}/v1/models`
}

function buildMiniMaxImageProbeUrl(baseUrl: string): string {
  const normalized = baseUrl.trim().replace(/\/+$/, '')
  const lower = normalized.toLowerCase()
  if (lower.endsWith('/v1/image_generation') || lower.endsWith('/image_generation')) {
    return normalized
  }
  if (lower.endsWith('/v1')) {
    return `${normalized}/image_generation`
  }
  return `${normalized}/v1/image_generation`
}

function buildDashScopeImageProbeUrl(baseUrl: string): string {
  const normalized = baseUrl.trim().replace(/\/+$/, '')
  if (/\/generation$/i.test(normalized)) return normalized
  const stripped = normalized
    .replace(/\/compatible-mode\/v1$/i, '')
    .replace(/\/api\/v1$/i, '')
    .replace(/\/+$/, '')
  return `${stripped}/api/v1/services/aigc/multimodal-generation/generation`
}

function buildGeminiModelProbeUrl(baseUrl: string, model: string): string {
  const normalized = baseUrl.trim().replace(/\/+$/, '')
  const stripped = normalized
    .replace(/\/v1beta\/openai$/i, '')
    .replace(/\/openai$/i, '')
    .replace(/\/v1beta$/i, '')
    .replace(/\/+$/, '')
  const cleanModel = model.trim().replace(/^models\//i, '')
  if (cleanModel) {
    return `${stripped}/v1beta/models/${encodeURIComponent(cleanModel)}`
  }
  return `${stripped}/v1beta/models`
}

function interpretDashScopeImageProbeResponse(
  status: number,
  bodyText: string,
  latencyMs: number
): ModelProviderConnectionTestResult {
  if (status === 401 || status === 403 || status === 402 || status === 404 || status === 429 || status >= 500) {
    const code = mapHttpErrorCode(status)
    return {
      ok: false,
      status,
      latencyMs,
      code,
      message: formatHttpErrorMessage(status, code, extractRemoteErrorMessage(bodyText))
    }
  }
  let parsedCode = ''
  try {
    const parsed = JSON.parse(bodyText) as { code?: unknown; output?: { code?: unknown } }
    parsedCode = String(parsed?.code ?? parsed?.output?.code ?? '').trim()
  } catch {
    parsedCode = ''
  }
  if (/InvalidApiKey|Unauthorized|AccessDenied/i.test(parsedCode)) {
    return {
      ok: false,
      status: 401,
      latencyMs,
      code: 'unauthorized',
      message: formatHttpErrorMessage(401, 'unauthorized', extractRemoteErrorMessage(bodyText))
    }
  }
  if (/Arrearage/i.test(parsedCode)) {
    return {
      ok: false,
      status: 402,
      latencyMs,
      code: 'payment_required',
      message: formatHttpErrorMessage(402, 'payment_required', extractRemoteErrorMessage(bodyText))
    }
  }
  if (/ModelNotFound/i.test(parsedCode)) {
    return {
      ok: false,
      status: 404,
      latencyMs,
      code: 'not_found',
      message: formatHttpErrorMessage(404, 'not_found', extractRemoteErrorMessage(bodyText))
    }
  }
  if (status === 400 || /InvalidParameter/i.test(parsedCode)) {
    return {
      ok: true,
      status,
      latencyMs,
      code: 'ok',
      message: `Connected (DashScope image endpoint reachable, ${latencyMs}ms).`
    }
  }
  if (status >= 200 && status < 300) {
    return {
      ok: true,
      status,
      latencyMs,
      code: 'ok',
      message: `Connected (HTTP ${status}, ${latencyMs}ms).`
    }
  }
  const code = mapHttpErrorCode(status)
  return {
    ok: false,
    status,
    latencyMs,
    code,
    message: formatHttpErrorMessage(status, code, extractRemoteErrorMessage(bodyText))
  }
}

function clampTimeoutMs(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_TIMEOUT_MS
  return Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Math.trunc(value)))
}

function describeFetchError(error: unknown): string {
  const parts: string[] = []
  let current: unknown = error
  for (let depth = 0; depth < 5 && current != null; depth += 1) {
    if (current instanceof AggregateError && current.errors.length > 0) {
      current = current.errors[0]
      continue
    }
    if (!(current instanceof Error)) {
      parts.push(String(current))
      break
    }
    const code = (current as { code?: unknown }).code
    const codeText = typeof code === 'string' ? code : ''
    const message = current.message.trim()
    if (message) {
      parts.push(codeText && !message.includes(codeText) ? `${message} (${codeText})` : message)
    } else if (codeText) {
      parts.push(codeText)
    }
    current = current.cause
  }
  const unique = parts.filter((part, index) => parts.indexOf(part) === index)
  return unique.join(': ') || 'Network request failed.'
}

function extractDiscoveredModels(text: string): string[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(text) as unknown
  } catch {
    return []
  }
  if (!parsed || typeof parsed !== 'object') return []
  const record = parsed as { data?: unknown; models?: unknown }
  const rows = Array.isArray(record.data)
    ? record.data
    : Array.isArray(record.models)
      ? record.models
      : []
  const ids: string[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const item = row as { id?: unknown; name?: unknown; model?: unknown }
    const rawId =
      typeof item.id === 'string'
        ? item.id
        : typeof item.name === 'string'
          ? item.name
          : typeof item.model === 'string'
            ? item.model
            : ''
    const id = rawId.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
    if (ids.length >= MAX_DISCOVERED_MODELS) break
  }
  return ids
}

function extractRemoteErrorMessage(text: string): string {
  try {
    const parsed = JSON.parse(text) as {
      error?: { message?: unknown } | string
      message?: unknown
      base_resp?: { status_msg?: unknown }
    }
    if (typeof parsed.error === 'string' && parsed.error.trim()) return parsed.error.trim().slice(0, 240)
    if (parsed.error && typeof parsed.error === 'object' && typeof parsed.error.message === 'string' && parsed.error.message.trim()) {
      return parsed.error.message.trim().slice(0, 240)
    }
    if (typeof parsed.message === 'string' && parsed.message.trim()) {
      return parsed.message.trim().slice(0, 240)
    }
    if (typeof parsed.base_resp?.status_msg === 'string' && parsed.base_resp.status_msg.trim()) {
      return parsed.base_resp.status_msg.trim().slice(0, 240)
    }
  } catch {
    // Plain text fallback below.
  }
  return text.replace(/\s+/g, ' ').trim().slice(0, 200)
}

function mapHttpErrorCode(status: number): NonNullable<ModelProviderConnectionTestResult['code']> {
  if (status === 401 || status === 403) return 'unauthorized'
  if (status === 402) return 'payment_required'
  if (status === 404) return 'not_found'
  if (status === 429) return 'rate_limited'
  if (status >= 500) return 'server_error'
  return 'network_error'
}

function formatHttpErrorMessage(status: number, code: NonNullable<ModelProviderConnectionTestResult['code']>, detail: string): string {
  const suffix = detail ? `: ${detail}` : ''
  switch (code) {
    case 'unauthorized':
      return `Authentication failed (HTTP ${status})${suffix}`
    case 'payment_required':
      return `Insufficient balance or billing required (HTTP ${status})${suffix}`
    case 'not_found':
      return `Endpoint not found (HTTP ${status})${suffix}`
    case 'rate_limited':
      return `Rate limited by provider (HTTP ${status})${suffix}`
    case 'server_error':
      return `Provider server error (HTTP ${status})${suffix}`
    default:
      return `Provider returned HTTP ${status}${suffix}`
  }
}

async function fetchWithSafeRedirects(
  initialUrl: string,
  init: RequestInit,
  signal: AbortSignal
): Promise<Response | { blockedMessage: string }> {
  let currentUrl = initialUrl
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await fetch(currentUrl, {
      ...init,
      redirect: 'manual',
      signal
    })
    if (
      response.status >= 300 &&
      response.status < 400 &&
      response.headers.get('location')
    ) {
      if (hop === MAX_REDIRECTS) {
        return { blockedMessage: 'Too many redirects from provider endpoint.' }
      }
      const location = response.headers.get('location')!
      let nextUrl: URL
      try {
        nextUrl = new URL(location, currentUrl)
      } catch {
        return { blockedMessage: 'Provider returned an invalid redirect location.' }
      }
      const checked = validateSafeHttpUrl(nextUrl.toString())
      if (!checked.ok) {
        return { blockedMessage: checked.message }
      }
      currentUrl = checked.url.toString()
      continue
    }
    return response
  }
  return { blockedMessage: 'Too many redirects from provider endpoint.' }
}

function interpretMiniMaxImageProbeResponse(
  status: number,
  bodyText: string,
  latencyMs: number
): ModelProviderConnectionTestResult {
  if (status === 401 || status === 403 || status === 402 || status === 404 || status === 429 || status >= 500) {
    const code = mapHttpErrorCode(status)
    return {
      ok: false,
      status,
      latencyMs,
      code,
      message: formatHttpErrorMessage(status, code, extractRemoteErrorMessage(bodyText))
    }
  }
  let baseResp: { status_code?: unknown; status_msg?: unknown } | undefined
  try {
    const parsed = JSON.parse(bodyText) as { base_resp?: { status_code?: unknown; status_msg?: unknown } }
    baseResp = parsed?.base_resp
  } catch {
    baseResp = undefined
  }
  const statusCode = typeof baseResp?.status_code === 'number' ? baseResp.status_code : undefined
  const statusMsg = typeof baseResp?.status_msg === 'string' ? baseResp.status_msg.trim() : ''
  if (statusCode === 1004 || statusCode === 2049) {
    return {
      ok: false,
      status: 401,
      latencyMs,
      code: 'unauthorized',
      message: `Authentication failed (${statusCode})${statusMsg ? `: ${statusMsg}` : ''}`
    }
  }
  if (statusCode === 1008) {
    return {
      ok: false,
      status: 402,
      latencyMs,
      code: 'payment_required',
      message: `Insufficient balance (${statusCode})${statusMsg ? `: ${statusMsg}` : ''}`
    }
  }
  if (statusCode === 1002 || statusCode === 2056) {
    return {
      ok: false,
      status: 429,
      latencyMs,
      code: 'rate_limited',
      message: `Rate limited (${statusCode})${statusMsg ? `: ${statusMsg}` : ''}`
    }
  }
  if (status >= 200 && status < 300 || status === 400 || status === 422) {
    return {
      ok: true,
      status,
      latencyMs,
      code: 'ok',
      message: 'MiniMax image endpoint is reachable and credentials were accepted.'
    }
  }
  const code = mapHttpErrorCode(status)
  return {
    ok: false,
    status,
    latencyMs,
    code,
    message: formatHttpErrorMessage(status, code, extractRemoteErrorMessage(bodyText))
  }
}

export async function testModelProviderConnection(
  payload: ModelProviderConnectionTestPayload
): Promise<ModelProviderConnectionTestResult> {
  const validated = validateSafeHttpUrl(payload.baseUrl)
  if (!validated.ok) {
    return {
      ok: false,
      latencyMs: 0,
      code: 'invalid_url',
      message: validated.message
    }
  }

  const normalizedBaseUrl = validated.url.toString().replace(/\/+$/, '')
  const apiKey = typeof payload.apiKey === 'string' ? payload.apiKey.trim() : ''
  const apiFormat = payload.apiFormat ?? 'auto'
  const timeoutMs = clampTimeoutMs(payload.timeoutMs)
  const startedAt = Date.now()
  const signal = AbortSignal.timeout(timeoutMs)

  let probeUrl: string
  let method: 'GET' | 'POST' = 'GET'
  let headers: Record<string, string>
  let body: string | undefined

  if (apiFormat === 'messages') {
    probeUrl = buildAnthropicModelsUrl(normalizedBaseUrl)
    headers = {
      Accept: 'application/json',
      'anthropic-version': ANTHROPIC_API_VERSION,
      ...(apiKey ? { 'x-api-key': apiKey } : {})
    }
  } else if (apiFormat === 'minimax-image') {
    probeUrl = buildMiniMaxImageProbeUrl(normalizedBaseUrl)
    method = 'POST'
    headers = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {})
    }
    // Lightweight empty-prompt probe validates endpoint reachability and API key
    // without triggering billable image generation.
    body = JSON.stringify({
      model: payload.model?.trim() || 'image-01',
      prompt: ''
    })
  } else if (apiFormat === 'dashscope-image') {
    probeUrl = buildDashScopeImageProbeUrl(normalizedBaseUrl)
    method = 'POST'
    headers = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {})
    }
    // Empty-prompt probe verifies API key, model visibility, and DashScope endpoint
    // without triggering billable generation.
    body = JSON.stringify({
      model: payload.model?.trim() || 'qwen-image-3.0',
      input: { messages: [{ role: 'user', content: [{ text: '' }] }] },
      parameters: {}
    })
  } else if (apiFormat === 'gemini-image') {
    probeUrl = buildGeminiModelProbeUrl(normalizedBaseUrl, payload.model?.trim() || '')
    headers = {
      Accept: 'application/json',
      ...(apiKey ? { 'x-goog-api-key': apiKey } : {})
    }
  } else {
    probeUrl = upstreamOpenAiModelsUrl(stripTrailingKnownEndpointPath(normalizedBaseUrl))
    headers = {
      Accept: 'application/json',
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {})
    }
  }

  try {
    const response = await fetchWithSafeRedirects(
      probeUrl,
      {
        method,
        headers,
        ...(body !== undefined ? { body } : {})
      },
      signal
    )
    const latencyMs = Math.max(0, Date.now() - startedAt)
    if ('blockedMessage' in response) {
      return {
        ok: false,
        latencyMs,
        code: 'invalid_url',
        message: response.blockedMessage
      }
    }

    const text = await response.text()
    if (apiFormat === 'minimax-image') {
      return interpretMiniMaxImageProbeResponse(response.status, text, latencyMs)
    }
    if (apiFormat === 'dashscope-image') {
      return interpretDashScopeImageProbeResponse(response.status, text, latencyMs)
    }

    if (!response.ok) {
      const code = mapHttpErrorCode(response.status)
      const detail = extractRemoteErrorMessage(text)
      return {
        ok: false,
        status: response.status,
        latencyMs,
        code,
        message: formatHttpErrorMessage(response.status, code, detail)
      }
    }

    const models = extractDiscoveredModels(text)
    const localHint = isLocalBaseUrl(normalizedBaseUrl) ? ' (local)' : ''
    const message = models.length > 0
      ? `Connected${localHint} — discovered ${models.length} model${models.length === 1 ? '' : 's'}.`
      : `Connected${localHint} (HTTP ${response.status}).`

    return {
      ok: true,
      status: response.status,
      latencyMs,
      code: 'ok',
      message,
      ...(models.length > 0 ? { models } : {})
    }
  } catch (error) {
    const latencyMs = Math.max(0, Date.now() - startedAt)
    const isTimeout =
      (error instanceof DOMException && (error.name === 'TimeoutError' || error.name === 'AbortError')) ||
      (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError'))
    if (isTimeout) {
      return {
        ok: false,
        latencyMs,
        code: 'timeout',
        message: `Connection timed out after ${timeoutMs}ms.`
      }
    }
    return {
      ok: false,
      latencyMs,
      code: 'network_error',
      message: describeFetchError(error)
    }
  }
}
