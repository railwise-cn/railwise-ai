import type {
  AppSettingsV1,
  ModelEndpointFormat,
  ScheduleImDeliveryTargetV1,
  ScheduleKind,
  ScheduleRunMode,
  ScheduledTaskV1
} from '../shared/app-settings'
import {
  DEFAULT_SCHEDULE_MODEL,
  DEFAULT_SCHEDULE_REASONING_EFFORT,
  modelEndpointPath,
  normalizeScheduleModelForProvider,
  resolveManagedRuntimeSettings
} from '../shared/app-settings'

const SCHEDULED_TASK_CANDIDATE_RE =
  /(?:提醒|定时|闹钟|通知|叫我|叫醒|稍后|之后|到点|分钟后|小时后|秒后|天后|明天|后天|今晚|每隔?\s*\d+\s*(?:分钟|小时|天)|每天|每日|汇总|快报|日报|later|remind|reminder|alarm|timer|schedule|scheduled|tomorrow|tonight|daily|every\s+\d+\s+(?:minutes?|hours?)|in\s+\d+\s+(?:seconds?|minutes?|hours?|days?|weeks?))/iu

const ISO_WITH_TIMEZONE_RE = /(?:[zZ]|[+-]\d{2}:\d{2})$/u
const DETECTOR_TIMEOUT_MS = 12_000

type DetectionPayload = {
  shouldCreateTask?: boolean
  scheduleKind?: 'at' | 'interval' | 'daily'
  scheduleAt?: string
  everyMinutes?: number
  timeOfDay?: string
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
  scheduleKind: Exclude<ScheduleKind, 'manual'>
  sourceText: string
  reminderBody: string
  runAt: Date
  scheduleAt: string
  everyMinutes?: number
  timeOfDay?: string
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

function formatNextDailyDate(now: Date, hour: number, minute: number): Date {
  const next = new Date(now.getTime())
  next.setHours(hour, minute, 0, 0)
  if (next.getTime() <= now.getTime()) {
    next.setDate(next.getDate() + 1)
  }
  return next
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function parseChineseRecurringBody(raw: string): string {
  const cleaned = raw
    .replace(/^(?:请|帮我|麻烦|定时|自动|按时|给我|向群里)?/u, '')
    .replace(/^(?:提醒(?:我|一下|一次|一声)?|通知(?:我|一下|一次)?)\s*/u, '')
    .trim()
  return normalizeReminderBody(cleaned || raw)
}

/**
 * Deterministic parser for clear recurring Chinese/English monitoring schedules such as:
 * - "每2小时提醒一次穿越监测快报"
 * - "每4小时汇总静力水准"
 * - "每15分钟巡检自动化全站仪"
 * - "每天早上8点发送监测日报"
 * - "每天18:30汇总当日沉降"
 */
export function parseRecurringScheduledTaskRequest(
  sourceText: string,
  now = new Date()
): ParsedClawScheduledTaskRequest | null {
  const text = sourceText.trim()
  if (!text) return null

  // 1. Interval pattern: 每(隔)? N 小时/分钟 ...
  const zhInterval = /^.*?每隔?\s*(\d+(?:\.\d+)?)\s*(小时|个小时|h|hr|hours?|分钟|分|min|minutes?)\s*(?:定时|自动)?\s*(.+)$/iu.exec(text)
  if (zhInterval) {
    const amount = Number(zhInterval[1])
    const unit = zhInterval[2]!.toLowerCase()
    const rest = zhInterval[3]!.trim()
    if (Number.isFinite(amount) && amount > 0 && rest) {
      const isHour = unit.includes('小时') || unit.startsWith('h')
      const everyMinutes = Math.max(1, Math.min(10_080, Math.round(isHour ? amount * 60 : amount)))
      const reminderBody = parseChineseRecurringBody(rest)
      if (!reminderBody) return null
      const runAt = new Date(now.getTime() + everyMinutes * 60_000)
      const scheduleAt = runAt.toISOString()
      const taskName = normalizeReminderName(reminderBody)
      const cadenceLabel =
        everyMinutes % 60 === 0 ? `每 ${everyMinutes / 60} 小时` : `每 ${everyMinutes} 分钟`
      return {
        kind: 'create',
        scheduleKind: 'interval',
        sourceText,
        reminderBody,
        runAt,
        scheduleAt,
        everyMinutes,
        taskName,
        taskPrompt: buildTaskPrompt(reminderBody),
        confirmationText: `已创建循环定时任务：${cadenceLabel}执行「${reminderBody}」，首次预计于 ${runAt.toLocaleString()} 运行并回推结果。`
      }
    }
  }

  // 2. Daily pattern: 每天/每日 (早上/上午/下午/晚上)? H点(半|M分)? or HH:MM ...
  const zhDaily = /^.*?(?:每天|每日)\s*(早上|早晨|早|上午|中午|下午|晚上|晚)?\s*(\d{1,2})\s*(?:(?::|：)\s*(\d{2})|[点时]\s*(?:(半)|(\d{1,2})\s*分?)?)\s*(.+)$/iu.exec(text)
  if (zhDaily) {
    const period = zhDaily[1] ?? ''
    let hour = Number(zhDaily[2])
    const minute = zhDaily[3]
      ? Number(zhDaily[3])
      : zhDaily[4] === '半'
        ? 30
        : zhDaily[5]
          ? Number(zhDaily[5])
          : 0
    const rest = zhDaily[6]!.trim()
    if ((period === '下午' || period === '晚上' || period === '晚') && hour >= 1 && hour < 12) {
      hour += 12
    } else if (period === '中午' && hour >= 1 && hour <= 5) {
      hour += 12
    }
    if (Number.isInteger(hour) && hour >= 0 && hour <= 23 && Number.isInteger(minute) && minute >= 0 && minute <= 59 && rest) {
      const timeOfDay = `${pad2(hour)}:${pad2(minute)}`
      const reminderBody = parseChineseRecurringBody(rest)
      if (!reminderBody) return null
      const runAt = formatNextDailyDate(now, hour, minute)
      const scheduleAt = runAt.toISOString()
      const taskName = normalizeReminderName(reminderBody)
      return {
        kind: 'create',
        scheduleKind: 'daily',
        sourceText,
        reminderBody,
        runAt,
        scheduleAt,
        timeOfDay,
        taskName,
        taskPrompt: buildTaskPrompt(reminderBody),
        confirmationText: `已创建每日定时任务：每天 ${timeOfDay} 执行「${reminderBody}」，下次运行时间 ${runAt.toLocaleString()}。`
      }
    }
  }

  // 3. English interval: "every 2 hours ..." / "every 30 minutes ..."
  const enInterval = /^.*?every\s+(\d+)\s*(hours?|hrs?|minutes?|mins?)\s+(?:to\s+)?(.+)$/iu.exec(text)
  if (enInterval) {
    const amount = Number(enInterval[1])
    const unit = enInterval[2]!.toLowerCase()
    const rest = enInterval[3]!.trim()
    if (Number.isFinite(amount) && amount > 0 && rest) {
      const everyMinutes = Math.max(1, Math.min(10_080, Math.round(unit.startsWith('h') ? amount * 60 : amount)))
      const reminderBody = normalizeReminderBody(rest)
      if (!reminderBody) return null
      const runAt = new Date(now.getTime() + everyMinutes * 60_000)
      return {
        kind: 'create',
        scheduleKind: 'interval',
        sourceText,
        reminderBody,
        runAt,
        scheduleAt: runAt.toISOString(),
        everyMinutes,
        taskName: normalizeReminderName(reminderBody),
        taskPrompt: buildTaskPrompt(reminderBody),
        confirmationText: `Scheduled recurring task every ${everyMinutes} minutes: "${reminderBody}".`
      }
    }
  }

  return null
}

function normalizeDetectedRequest(
  payload: DetectionPayload | null,
  sourceText: string,
  now = new Date()
): ParsedClawScheduledTaskRequest | null {
  if (!payload?.shouldCreateTask) return null
  const reminderBody = normalizeReminderBody(typeof payload.reminderBody === 'string' ? payload.reminderBody : '')
  if (!reminderBody) return null
  const taskName =
    typeof payload.taskName === 'string' && payload.taskName.trim()
      ? normalizeReminderName(payload.taskName)
      : normalizeReminderName(reminderBody)

  if (payload.scheduleKind === 'interval') {
    const everyMinutes = Number(payload.everyMinutes)
    if (!Number.isFinite(everyMinutes) || everyMinutes < 1) return null
    const clamped = Math.min(10_080, Math.round(everyMinutes))
    const runAt = new Date(now.getTime() + clamped * 60_000)
    return {
      kind: 'create',
      scheduleKind: 'interval',
      sourceText,
      reminderBody,
      runAt,
      scheduleAt: runAt.toISOString(),
      everyMinutes: clamped,
      taskName,
      taskPrompt: buildTaskPrompt(reminderBody),
      confirmationText: `已创建循环定时任务：每 ${clamped % 60 === 0 ? `${clamped / 60} 小时` : `${clamped} 分钟`}执行「${reminderBody}」。`
    }
  }

  if (payload.scheduleKind === 'daily') {
    const timeOfDay = typeof payload.timeOfDay === 'string' ? payload.timeOfDay.trim() : ''
    const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(timeOfDay)
    if (!match) return null
    const runAt = formatNextDailyDate(now, Number(match[1]), Number(match[2]))
    return {
      kind: 'create',
      scheduleKind: 'daily',
      sourceText,
      reminderBody,
      runAt,
      scheduleAt: runAt.toISOString(),
      timeOfDay,
      taskName,
      taskPrompt: buildTaskPrompt(reminderBody),
      confirmationText: `已创建每日定时任务：每天 ${timeOfDay} 执行「${reminderBody}」。`
    }
  }

  const scheduleAt = typeof payload.scheduleAt === 'string' ? payload.scheduleAt.trim() : ''
  if (!scheduleAt || !ISO_WITH_TIMEZONE_RE.test(scheduleAt)) return null
  const runAt = new Date(scheduleAt)
  if (!Number.isFinite(runAt.getTime()) || runAt.getTime() <= now.getTime()) return null
  return {
    kind: 'create',
    scheduleKind: 'at',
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
    'You are a structured extractor for one-shot and recurring scheduled reminder/report requests.',
    `Current local datetime: ${localIso} (timezone: ${timezone}).`,
    'Return JSON only. No markdown. No prose.',
    'Decide whether the user is explicitly asking to create a scheduled reminder, monitoring bulletin, or recurring task.',
    'For a one-shot future task, return: {"shouldCreateTask":true,"scheduleKind":"at","scheduleAt":"ISO8601 with explicit timezone offset","reminderBody":"short content","taskName":"short task name"}',
    'For an interval recurring task (e.g. every 2 hours), return: {"shouldCreateTask":true,"scheduleKind":"interval","everyMinutes":120,"reminderBody":"short content","taskName":"short task name"}',
    'For a daily recurring task (e.g. every day at 08:00), return: {"shouldCreateTask":true,"scheduleKind":"daily","timeOfDay":"08:00","reminderBody":"short content","taskName":"short task name"}',
    'If no, return: {"shouldCreateTask":false}',
    'Rules:',
    '- Return true when the user explicitly requests a future one-shot or recurring (interval / daily) reminder or scheduled report.',
    '- For `at`, `scheduleAt` must be a future absolute timestamp with explicit local timezone offset.',
    '- For `interval`, `everyMinutes` must be a positive integer between 1 and 10080.',
    '- For `daily`, `timeOfDay` must be 24-hour HH:MM.',
    '- If the schedule time or cadence is ambiguous or missing, return false.'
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
  const deterministicRecurring = parseRecurringScheduledTaskRequest(sourceText, now)
  if (deterministicRecurring) return deterministicRecurring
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
  deliveryTarget?: ScheduleImDeliveryTargetV1
}): ScheduledTaskV1 {
  const now = options.now ?? new Date().toISOString()
  const scheduleKind = options.request.scheduleKind ?? 'at'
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
      kind: scheduleKind,
      everyMinutes: options.request.everyMinutes ?? 60,
      timeOfDay: options.request.timeOfDay ?? '09:00',
      atTime: scheduleKind === 'at' ? options.request.scheduleAt : ''
    },
    ...(options.deliveryTarget ? { deliveryTarget: options.deliveryTarget } : {}),
    createdAt: now,
    updatedAt: now,
    lastRunAt: '',
    nextRunAt: options.request.scheduleAt,
    lastStatus: 'idle',
    lastMessage: '',
    lastThreadId: ''
  }
}
