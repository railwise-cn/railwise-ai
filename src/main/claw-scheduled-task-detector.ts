import type { AppSettingsV1, ModelEndpointFormat, ScheduleRunMode, ScheduledTaskV1 } from '../shared/app-settings'
import {
  DEFAULT_SCHEDULE_MODEL,
  DEFAULT_SCHEDULE_REASONING_EFFORT,
  modelEndpointPath,
  normalizeScheduleModelForProvider,
  resolveManagedRuntimeSettings
} from '../shared/app-settings'

const SCHEDULED_TASK_CANDIDATE_RE =
  /(?:提醒|定时|闹钟|通知|叫我|叫醒|稍后|之后|到点|分钟后|小时后|秒后|天后|明天|后天|今晚|later|remind|reminder|alarm|timer|schedule|scheduled|tomorrow|tonight|in\s+\d+\s+(?:seconds?|minutes?|hours?|days?|weeks?))/iu

const ISO_WITH_TIMEZONE_RE = /(?:[zZ]|[+-]\d{2}:\d{2})$/u
const DETECTOR_TIMEOUT_MS = 12_000

type DetectionPayload = {
  shouldCreateTask?: boolean
  scheduleAt?: string
  reminderBody?: string
  taskName?: string
}

type DetectionRequestPayload = {
  url: string
  headers: Record<string, string>
  body: Record<string, unknown>
}

export type ParsedClawScheduledTaskRequest = {
  kind: 'create'
  sourceText: string
  reminderBody: string
  runAt: Date
  scheduleAt: string
  taskName: string
  taskPrompt: string
  confirmationText: string
}

function normalizeReminderBody(value: string): string {
  return value
    .trim()
    .replace(/^[,，:：\s]+/u, '')
    .replace(/[。！？!?~～\s]+$/u, '')
    .replace(/^(?:一下|一声|一下子)\s*/u, '')
    .trim()
}

function normalizeReminderName(value: string): string {
  const normalized = value
    .replace(/[。！？!?]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!normalized) return 'Reminder'
  const compact = normalized.length > 20 ? normalized.slice(0, 20).trim() : normalized
  return /(?:提醒|reminder)$/iu.test(compact) ? compact : `${compact} reminder`
}

function buildTaskPrompt(body: string): string {
  if (!body) return '⏰ Reminder'
  if (body.startsWith('⏰')) return body
  if (/^提醒[:：]?/u.test(body)) return `⏰ ${body}`
  if (/^remind(?:er)?[:：]?\s*/iu.test(body)) return `⏰ ${body}`
  return `⏰ Reminder: ${body}`
}

function formatRelativeDelayLabel(now: Date, runAt: Date): string {
  const diffMs = Math.max(0, runAt.getTime() - now.getTime())
  const minuteMs = 60_000
  const hourMs = 3_600_000
  const dayMs = 86_400_000
  if (diffMs < minuteMs) {
    const seconds = Math.max(1, Math.round(diffMs / 1000))
    return `${seconds}s later`
  }
  if (diffMs < hourMs) {
    const minutes = Math.max(1, Math.round(diffMs / minuteMs))
    return `${minutes}min later`
  }
  if (diffMs < dayMs) {
    const hours = Math.max(1, Math.round(diffMs / hourMs))
    return `${hours}h later`
  }
  const days = Math.max(1, Math.round(diffMs / dayMs))
  return `${days}d later`
}

function formatConfirmationText(scheduleAt: string, runAt: Date, body: string, now: Date): string {
  const delayLabel = formatRelativeDelayLabel(now, runAt)
  const localText = runAt.toLocaleString()
  return `Scheduled. I will handle "${body}" at ${localText} (${delayLabel}).`
}

function extractFirstJsonObject(text: string): string | null {
  const trimmed = text.trim()
  if (!trimmed) return null
  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/iu)
  const candidate = fencedMatch?.[1]?.trim() || trimmed
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start === -1 || end === -1 || end <= start) return null
  return candidate.slice(start, end + 1)
}

function parseDetectionPayload(raw: string): DetectionPayload | null {
  const json = extractFirstJsonObject(raw)
  if (!json) return null
  try {
    const parsed = JSON.parse(json) as DetectionPayload
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function normalizeDetectedRequest(
  payload: DetectionPayload | null,
  sourceText: string,
  now = new Date()
): ParsedClawScheduledTaskRequest | null {
  if (!payload?.shouldCreateTask) return null
  const scheduleAt = typeof payload.scheduleAt === 'string' ? payload.scheduleAt.trim() : ''
  if (!scheduleAt || !ISO_WITH_TIMEZONE_RE.test(scheduleAt)) return null
  const runAt = new Date(scheduleAt)
  if (!Number.isFinite(runAt.getTime()) || runAt.getTime() <= now.getTime()) return null
  const reminderBody = normalizeReminderBody(typeof payload.reminderBody === 'string' ? payload.reminderBody : '')
  if (!reminderBody) return null
  const taskName =
    typeof payload.taskName === 'string' && payload.taskName.trim()
      ? normalizeReminderName(payload.taskName)
      : normalizeReminderName(reminderBody)
  return {
    kind: 'create',
    sourceText,
    reminderBody,
    runAt,
    scheduleAt,
    taskName,
    taskPrompt: buildTaskPrompt(reminderBody),
    confirmationText: formatConfirmationText(scheduleAt, runAt, reminderBody, now)
  }
}

function buildModelEndpointUrl(baseUrl: string, endpointFormat: ModelEndpointFormat): string {
  const path = modelEndpointPath(endpointFormat)
  const normalized = baseUrl.replace(/\/+$/, '')
  if (!normalized) return `/v1/${path}`
  if (normalized.endsWith(`/${path}`)) return normalized
  const base = stripKnownEndpointPath(normalized)
  if (base.endsWith('/v1')) return `${base}/${path}`
  if (base.endsWith('/beta')) {
    return `${base.slice(0, -5)}/v1/${path}`
  }
  return `${base}/v1/${path}`
}

function stripKnownEndpointPath(baseUrl: string): string {
  const lower = baseUrl.toLowerCase()
  for (const path of ['chat/completions', 'responses', 'messages']) {
    if (lower.endsWith(`/${path}`)) {
      return baseUrl.slice(0, -path.length).replace(/\/+$/, '')
    }
  }
  return baseUrl
}

function formatLocalIsoWithOffset(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  const offsetMinutes = -date.getTimezoneOffset()
  const sign = offsetMinutes >= 0 ? '+' : '-'
  const absOffset = Math.abs(offsetMinutes)
  const offsetHours = pad(Math.floor(absOffset / 60))
  const offsetMins = pad(absOffset % 60)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${offsetHours}:${offsetMins}`
}

export function buildDetectionPrompt(now: Date): string {
  const localIso = formatLocalIsoWithOffset(now)
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'local'
  return [
    'You are a structured extractor for one-shot reminder requests.',
    `Current local datetime: ${localIso} (timezone: ${timezone}).`,
    'Return JSON only. No markdown. No prose.',
    'Decide whether the user is explicitly asking to create a one-time scheduled reminder or delayed task.',
    'If yes, return: {"shouldCreateTask":true,"scheduleAt":"ISO8601 with explicit timezone offset","reminderBody":"short reminder content","taskName":"short task name"}',
    'If no, return: {"shouldCreateTask":false}',
    'Rules:',
    '- Only return true when the user explicitly wants a future one-shot reminder/task.',
    '- `scheduleAt` must be a future absolute timestamp with explicit local timezone offset.',
    '- `reminderBody` should be concise and describe what should happen at that time.',
    '- If the time is ambiguous, missing, or recurring, return false.'
  ].join('\n\n')
}

export function detectionModel(model: string, runtimeModel?: string): string {
  const trimmed = model.trim()
  if (trimmed && trimmed !== DEFAULT_SCHEDULE_MODEL) return trimmed
  const fallback = runtimeModel?.trim() ?? ''
  return fallback && fallback !== DEFAULT_SCHEDULE_MODEL ? fallback : 'deepseek-flash'
}

function buildDetectionRequest(input: {
  baseUrl: string
  apiKey: string
  endpointFormat: ModelEndpointFormat
  model: string
  systemPrompt: string
  sourceText: string
}): DetectionRequestPayload {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${input.apiKey}`
  }
  if (input.endpointFormat === 'messages') {
    headers['x-api-key'] = input.apiKey
    headers['anthropic-version'] = '2023-06-01'
  }
  if (input.endpointFormat === 'responses') {
    return {
      url: buildModelEndpointUrl(input.baseUrl, input.endpointFormat),
      headers,
      body: {
        model: input.model,
        instructions: input.systemPrompt,
        input: input.sourceText,
        max_output_tokens: 300,
        text: { format: { type: 'json_object' } }
      }
    }
  }
  if (input.endpointFormat === 'messages') {
    return {
      url: buildModelEndpointUrl(input.baseUrl, input.endpointFormat),
      headers,
      body: {
        model: input.model,
        system: input.systemPrompt,
        messages: [{ role: 'user', content: input.sourceText }],
        max_tokens: 300
      }
    }
  }
  return {
    url: buildModelEndpointUrl(input.baseUrl, input.endpointFormat),
    headers,
    body: {
      model: input.model,
      messages: [
        { role: 'system', content: input.systemPrompt },
        { role: 'user', content: input.sourceText }
      ],
      max_tokens: 300,
      response_format: { type: 'json_object' }
    }
  }
}

function extractDetectionContent(rawJson: string, endpointFormat: ModelEndpointFormat): string {
  const parsed = JSON.parse(rawJson) as Record<string, unknown>
  if (endpointFormat === 'responses') {
    if (typeof parsed.output_text === 'string') return parsed.output_text.trim()
    const output = parsed.output
    if (!Array.isArray(output)) return ''
    return output.map((item) => {
      if (!item || typeof item !== 'object') return ''
      const content = (item as { content?: unknown }).content
      if (!Array.isArray(content)) return ''
      return content.map((block) =>
        block && typeof block === 'object' && typeof (block as { text?: unknown }).text === 'string'
          ? (block as { text: string }).text
          : ''
      ).join('')
    }).join('').trim()
  }
  if (endpointFormat === 'messages') {
    const content = parsed.content
    if (!Array.isArray(content)) return ''
    return content.map((block) =>
      block && typeof block === 'object' && typeof (block as { text?: unknown }).text === 'string'
        ? (block as { text: string }).text
        : ''
    ).join('').trim()
  }
  const choices = parsed.choices
  if (!Array.isArray(choices)) return ''
  const first = choices[0]
  return first && typeof first === 'object'
    ? String((first as { message?: { content?: unknown } }).message?.content ?? '').trim()
    : ''
}

export function looksLikeClawScheduledTaskCandidate(text: string): boolean {
  return SCHEDULED_TASK_CANDIDATE_RE.test(text.trim())
}

export async function detectClawScheduledTaskRequest(
  settings: AppSettingsV1,
  sourceText: string,
  modelHint: string,
  now = new Date()
): Promise<ParsedClawScheduledTaskRequest | null> {
  if (!looksLikeClawScheduledTaskCandidate(sourceText)) return null
  const runtime = resolveManagedRuntimeSettings(settings)
  const apiKey = runtime.apiKey.trim()
  if (!apiKey) return null
  const detectionRequest = buildDetectionRequest({
    baseUrl: runtime.baseUrl,
    apiKey,
    endpointFormat: runtime.endpointFormat,
    model: detectionModel(normalizeScheduleModelForProvider(modelHint, runtime.providerId), runtime.model),
    systemPrompt: buildDetectionPrompt(now),
    sourceText
  })
  const response = await fetch(detectionRequest.url, {
    method: 'POST',
    headers: detectionRequest.headers,
    body: JSON.stringify(detectionRequest.body),
    signal: AbortSignal.timeout(DETECTOR_TIMEOUT_MS)
  })
  const text = await response.text()
  if (!response.ok) return null
  let content = ''
  try {
    content = extractDetectionContent(text, runtime.endpointFormat)
  } catch {
    return null
  }
  return normalizeDetectedRequest(parseDetectionPayload(content), sourceText, now)
}

export function buildScheduledTaskFromDetectedRequest(options: {
  request: ParsedClawScheduledTaskRequest
  workspaceRoot: string
  model: string
  mode: ScheduleRunMode
  id: string
  now?: string
}): ScheduledTaskV1 {
  const now = options.now ?? new Date().toISOString()
  return {
    id: options.id,
    title: options.request.taskName,
    enabled: true,
    prompt: options.request.taskPrompt,
    workspaceRoot: options.workspaceRoot.trim(),
    model: options.model.trim() || DEFAULT_SCHEDULE_MODEL,
    reasoningEffort: DEFAULT_SCHEDULE_REASONING_EFFORT,
    mode: options.mode,
    schedule: {
      kind: 'at',
      everyMinutes: 60,
      timeOfDay: '09:00',
      atTime: options.request.scheduleAt
    },
    createdAt: now,
    updatedAt: now,
    lastRunAt: '',
    nextRunAt: options.request.scheduleAt,
    lastStatus: 'idle',
    lastMessage: '',
    lastThreadId: ''
  }
}
